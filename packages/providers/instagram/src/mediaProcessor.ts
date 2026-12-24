/**
 * @file mediaProcessor.ts
 * @description Instagram media processor — reads a video's metadata with ffprobe, checks it
 *              against the limits of feed, Stories and Reels, and re-encodes a video for Reels
 *              with ffmpeg before uploading the result to storage. The two programs open their
 *              connections themselves, out of reach of the guarded fetch, so they never receive
 *              an address: they read a file this module downloaded.
 * @layer infrastructure
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "os";
import path from "path";
import { promisify } from "node:util";

import { createExternalApiCircuitBreaker, hashCallScope } from "@adapters/external-apis";
import { guardedFetch } from "@packages/egress";
import {
  isOk as _isOk,
  isErr,
  unwrap,
  AppError,
  COMMON_ERRORS,
  RegisteredError,
  type Result as _Result,
} from "@shared/types";
import client from "prom-client";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:instagram:media-processor");

const execFileAsync = promisify(execFile);

/**
 * The list of protocols the two programs may open, which are all of them by default: a downloaded
 * file may itself name an address, as a playlist does. An option of the input, so it goes ahead of
 * it (`protocol_whitelist`, https://ffmpeg.org/ffmpeg-protocols.html, "Protocol Options").
 */
const FILE_PROTOCOL_ONLY = ["-protocol_whitelist", "file"] as const;

/**
 * The one container the two programs read: MP4 and QuickTime, the two Instagram takes for a video,
 * which one demuxer opens. A playlist names files of the machine that reads it, so its demuxers
 * stay closed (`format_whitelist`, https://ffmpeg.org/ffmpeg-formats.html, "Format Options").
 */
const VIDEO_CONTAINER_ONLY = ["-format_whitelist", "mov"] as const;

/** Bounds a download in time, so a server that never ends its answer does not hold the call. */
const DOWNLOAD_TIMEOUT_MS = 120_000;

/** Bounds each program, so a file that hangs one leaves neither the program nor the file behind. */
const PROBE_TIMEOUT_MS = 30_000;
const ENCODE_TIMEOUT_MS = 180_000;

interface VideoMetadata {
  duration: number;
  width: number;
  height: number;
  format: string;
  bitrate: number;
  frameRate: number;
}

const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);

export class InstagramMediaProcessor {
  private storageBaseUrl: string;

  constructor(
    storageBaseUrl: string = process.env.MEDIA_STORAGE_URL || "https://your-storage.com"
  ) {
    this.storageBaseUrl = storageBaseUrl;
  }

  /**
   * Downloads a video to a private directory, which is removed whatever `use` does with it.
   */
  private async withDownloadedVideo<T>(
    videoUrl: string,
    use: (videoPath: string, directory: string) => Promise<T>
  ): Promise<T> {
    const directory = await mkdtemp(path.join(os.tmpdir(), "instagram-video-"));
    try {
      const response = await guardedFetch(videoUrl, {
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!response.ok || response.body === null) {
        logger.warn(
          { operation: "downloadVideo", status: response.status },
          "The server of a video did not give it"
        );
        throw RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE);
      }
      const videoPath = path.join(directory, "source");
      await writeFile(videoPath, response.body);
      return await use(videoPath, directory);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * Reads the metadata of a video on the disk with ffprobe.
   */
  private async probeVideo(videoPath: string): Promise<VideoMetadata> {
    const { stdout } = await execFileAsync(
      "ffprobe",
      [
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_streams",
        "-show_format",
        ...FILE_PROTOCOL_ONLY,
        ...VIDEO_CONTAINER_ONLY,
        videoPath,
      ],
      { timeout: PROBE_TIMEOUT_MS }
    );

    const probeData = JSON.parse(stdout);
    const videoStream = (probeData.streams as Record<string, unknown>[]).find(
      (s) => s.codec_type === "video"
    );
    if (!videoStream) {
      throw new Error("No video stream found");
    }

    const duration = parseFloat(String(probeData.format.duration || "0"));
    const bitrate = parseInt(String(probeData.format.bit_rate || "0"), 10);
    const width = (videoStream.width as number) || 0;
    const height = (videoStream.height as number) || 0;
    const frameRate = this.parseFrameRate(String(videoStream.r_frame_rate || "0/1"));
    const format = (probeData.format.format_name as string)?.split(",")[0] || "unknown";

    return {
      duration,
      width,
      height,
      format,
      bitrate,
      frameRate,
    };
  }

  /**
   * @method getVideoMetadata
   * @description Downloads a video and reads its duration, dimensions, container format, bitrate
   *   and frame rate with ffprobe, through the circuit breaker.
   * @param videoUrl - The address the video is downloaded from
   * @returns The metadata of the video's first video stream; the promise rejects when the
   *   download is refused or fails, or when ffprobe finds no video stream
   */
  async getVideoMetadata(videoUrl: string): Promise<VideoMetadata> {
    const metadataCall = async (): Promise<VideoMetadata> =>
      this.withDownloadedVideo(videoUrl, async (videoPath) => this.probeVideo(videoPath));

    return circuitBreaker.call("media-analysis", "get-metadata", metadataCall, [], {
      // The whole download, and the seconds ffprobe takes over the file.
      timeout: DOWNLOAD_TIMEOUT_MS + PROBE_TIMEOUT_MS,
      maxRetries: 2,
      baseDelay: 1000,
      jitterEnabled: true,
      // Each video gets a circuit state of its own, keyed by a hash of its location, so the
      // failures of one video open no circuit for the others, and the location itself is never
      // a key.
      cacheKeyDiscriminant: hashCallScope(videoUrl),
    });
  }

  /**
   * Parse frame rate from FFprobe format (e.g., "30/1" -> 30)
   */
  private parseFrameRate(frameRateString: string): number {
    const parts = frameRateString.split("/");
    if (parts.length === 2) {
      const numerator = parseInt(parts[0] || "0", 10);
      const denominator = parseInt(parts[1] || "1", 10);
      return denominator !== 0 ? numerator / denominator : 0;
    }
    return parseFloat(frameRateString) || 0;
  }

  /**
   * @method optimizeForReels
   * @description Downloads a video, re-encodes it for Reels (at most 90 seconds, 1080x1920) with
   *   ffmpeg and uploads the result to storage, through the circuit breaker; a video that is
   *   already 1080x1920 and at most 90 seconds long is returned as it is.
   * @param videoUrl - The address the source video is downloaded from
   * @returns The URL of the re-encoded video, or the source URL when no re-encoding is needed
   */
  async optimizeForReels(videoUrl: string): Promise<string> {
    const optimize = async (videoPath: string, directory: string): Promise<string> => {
      const metadata = await this.probeVideo(videoPath);

      // Check if optimization is needed
      const needsOptimization =
        metadata.duration > 90 || // Exceeds Reels limit
        metadata.width !== 1080 ||
        metadata.height !== 1920; // Not 9:16 aspect ratio

      if (!needsOptimization) {
        return videoUrl; // Return original if already optimized
      }

      const optimizedId = `reel_${Date.now()}`;
      const outputPath = path.join(directory, `${optimizedId}.mp4`);

      const args: string[] = [
        ...FILE_PROTOCOL_ONLY,
        ...VIDEO_CONTAINER_ONLY,
        "-i",
        videoPath,
        "-t",
        String(Math.min(90, metadata.duration)),
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-preset",
        "fast",
        "-crf",
        "23",
        "-movflags",
        "+faststart",
        "-vf",
        "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920",
        "-y",
        outputPath,
      ];

      await execFileAsync("ffmpeg", args, { timeout: ENCODE_TIMEOUT_MS });

      // Upload optimized video to storage
      const { createS3StorageAdapter } = await import("@adapters/storage-s3");

      if (!process.env.AWS_REGION || !process.env.AWS_S3_BUCKET) {
        throw AppError.configuration(
          "AWS_REGION and AWS_S3_BUCKET environment variables are required"
        );
      }

      const s3Config = {
        region: process.env.AWS_REGION,
        bucket: process.env.AWS_S3_BUCKET,
        ...(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY
          ? {
              accessKeyId: process.env.AWS_ACCESS_KEY_ID,
              secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
            }
          : {}),
        ...(process.env.AWS_ENDPOINT ? { endpoint: process.env.AWS_ENDPOINT } : {}),
      };

      const storageAdapter = createS3StorageAdapter(s3Config);
      const fileBuffer = await readFile(outputPath);
      const filename = `reels/${optimizedId}.mp4`;

      const signatureResult = await storageAdapter.generateUploadSignature(filename, "video/mp4");

      if (isErr(signatureResult)) {
        throw AppError.externalService(
          "s3",
          `Failed to generate upload signature: ${signatureResult.error}`
        );
      }

      const signature = unwrap(signatureResult);
      const formData = new FormData();

      Object.entries(signature.fields).forEach(([key, value]) => {
        formData.append(key, value);
      });

      const fileBlob = new Blob([new Uint8Array(fileBuffer)], { type: "video/mp4" });
      formData.append("file", fileBlob);

      const uploadResponse = await guardedFetch(signature.url, {
        method: "POST",
        body: formData,
      });

      if (!uploadResponse.ok) {
        throw AppError.externalService(
          "s3",
          `Upload failed: ${uploadResponse.status} ${uploadResponse.statusText}`
        );
      }

      const mediaUrl = `${signature.url}${signature.fields.key}`;
      return mediaUrl;
    };
    const optimizeCall = async (): Promise<string> => this.withDownloadedVideo(videoUrl, optimize);

    return circuitBreaker.call("reel-optimization", "optimize-reel", optimizeCall, [], {
      // The whole download, and what each of the two programs may take over the file.
      timeout: DOWNLOAD_TIMEOUT_MS + PROBE_TIMEOUT_MS + ENCODE_TIMEOUT_MS,
      maxRetries: 1,
      baseDelay: 3000,
      jitterEnabled: true,
      // Each source video gets a circuit state of its own, keyed by a hash of its location, so
      // one video that keeps failing to re-encode opens no circuit for the others.
      cacheKeyDiscriminant: hashCallScope(videoUrl),
    });
  }

  /**
   * @method validateVideo
   * @description Checks a video's duration, aspect ratio and estimated file size against the
   *   limits of the chosen Instagram placement.
   * @param videoUrl - The location of the video to check
   * @param contentType - The placement the video is meant for
   * @returns Whether the video is valid, the issues that block it and the recommendations
   */
  async validateVideo(
    videoUrl: string,
    contentType: "FEED" | "STORIES" | "REELS"
  ): Promise<{
    valid: boolean;
    issues: string[];
    recommendations: string[];
  }> {
    const metadata = await this.getVideoMetadata(videoUrl);
    const issues: string[] = [];
    const recommendations: string[] = [];

    // Check duration limits
    switch (contentType) {
      case "STORIES":
        if (metadata.duration > 60) {
          issues.push("Stories videos must be 60 seconds or less");
          recommendations.push("Consider splitting into multiple Story segments");
        }
        break;
      case "REELS":
        if (metadata.duration > 90) {
          issues.push("Reels videos must be 90 seconds or less");
          recommendations.push("Trim video to 90 seconds or less");
        }
        if (metadata.duration < 5) {
          issues.push("Reels should be at least 5 seconds for optimal visibility");
        }
        break;
      case "FEED":
        if (metadata.duration > 600) {
          // 10 minutes
          issues.push("Feed videos should be under 10 minutes");
        }
        break;
    }

    // Check aspect ratio recommendations
    const aspectRatio = metadata.width / metadata.height;
    if (contentType === "STORIES" || contentType === "REELS") {
      if (Math.abs(aspectRatio - 9 / 16) > 0.1) {
        recommendations.push("Use 9:16 aspect ratio for optimal display in Stories/Reels");
      }
    }

    // Check file size (estimate)
    const estimatedFileSizeMB = (metadata.bitrate * metadata.duration) / (8 * 1024 * 1024);
    if (estimatedFileSizeMB > 100) {
      issues.push("Video file size may be too large");
      recommendations.push("Consider reducing bitrate or resolution");
    }

    return {
      valid: issues.length === 0,
      issues,
      recommendations,
    };
  }
}
