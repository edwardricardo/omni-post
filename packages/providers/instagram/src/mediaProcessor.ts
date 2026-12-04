/**
 * @file mediaProcessor.ts
 * @description Instagram media processor — reads a video's metadata with ffprobe, checks it
 *              against the limits of feed, Stories and Reels, and re-encodes a video for Reels
 *              with ffmpeg before uploading the result to storage.
 * @layer infrastructure
 */
import { execFile } from "node:child_process";
import fs from "fs";
import os from "os";
import path from "path";
import { promisify } from "node:util";

import { createExternalApiCircuitBreaker, hashCallScope } from "@adapters/external-apis";
import { isOk as _isOk, isErr, unwrap, AppError, type Result as _Result } from "@shared/types";
import client from "prom-client";

const execFileAsync = promisify(execFile);

export interface VideoSegment {
  id: string;
  url: string;
  duration: number; // Duration in seconds
  sequence: number; // Order in the sequence
  startTime: number; // Start time in original video
  endTime: number; // End time in original video
}

export interface VideoSplitOptions {
  segmentLength?: number; // Length of each segment in seconds (default: 15)
  maxSegments?: number; // Maximum number of segments (default: 100 for Stories limit)
  aspectRatio?: "9:16" | "1:1" | "16:9"; // Target aspect ratio
  quality?: "low" | "medium" | "high"; // Video quality
  addTransitions?: boolean; // Add fade transitions between segments
}

export interface VideoMetadata {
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
   * @method getVideoMetadata
   * @description Reads the duration, dimensions, container format, bitrate and frame rate of a
   *   video with ffprobe, through the circuit breaker.
   * @param videoUrl - The location of the video ffprobe reads
   * @returns The metadata of the video's first video stream
   */
  async getVideoMetadata(videoUrl: string): Promise<VideoMetadata> {
    const metadataCall = async (): Promise<VideoMetadata> => {
      const { stdout } = await execFileAsync("ffprobe", [
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_streams",
        "-show_format",
        videoUrl,
      ]);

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
    };

    return circuitBreaker.call("media-analysis", "get-metadata", metadataCall, [], {
      timeout: 30000,
      maxRetries: 2,
      baseDelay: 1000,
      jitterEnabled: true,
      // Scope by the media resource so distinct videos get distinct cache/STATE
      // partitions (mirrors the tiktok videoProcessor precedent). Disclosure is
      // already closed by the generic dispatcher (D8); this keys per resource.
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
   * @description Re-encodes a video for Reels (at most 90 seconds, 1080x1920) with ffmpeg and
   *   uploads the result to storage, through the circuit breaker; a video that is already
   *   1080x1920 and at most 90 seconds long is returned as it is.
   * @param videoUrl - The location of the source video
   * @returns The URL of the re-encoded video, or the source URL when no re-encoding is needed
   */
  async optimizeForReels(videoUrl: string): Promise<string> {
    const optimizeCall = async (): Promise<string> => {
      const metadata = await this.getVideoMetadata(videoUrl);

      // Check if optimization is needed
      const needsOptimization =
        metadata.duration > 90 || // Exceeds Reels limit
        metadata.width !== 1080 ||
        metadata.height !== 1920; // Not 9:16 aspect ratio

      if (!needsOptimization) {
        return videoUrl; // Return original if already optimized
      }

      const tempDir = os.tmpdir();
      const optimizedId = `reel_${Date.now()}`;
      const outputPath = path.join(tempDir, `${optimizedId}.mp4`);

      const args: string[] = [
        "-i",
        videoUrl,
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

      await execFileAsync("ffmpeg", args);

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
      const fileBuffer = await fs.promises.readFile(outputPath);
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

      const uploadResponse = await fetch(signature.url, {
        method: "POST",
        body: formData,
      });

      if (!uploadResponse.ok) {
        throw AppError.externalService(
          "s3",
          `Upload failed: ${uploadResponse.status} ${uploadResponse.statusText}`
        );
      }

      // Clean up temporary file
      await fs.promises.unlink(outputPath).catch(() => {});

      const mediaUrl = `${signature.url}${signature.fields.key}`;
      return mediaUrl;
    };

    return circuitBreaker.call("reel-optimization", "optimize-reel", optimizeCall, [], {
      timeout: 180000, // 3 minutes for Reel optimization
      maxRetries: 1,
      baseDelay: 3000,
      jitterEnabled: true,
      // Scope by the source video so distinct reels get distinct cache/STATE
      // partitions (D8 already closes disclosure).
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
