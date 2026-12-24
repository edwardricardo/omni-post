/**
 * @file reels.ts
 * @description Facebook Reels service — uploads and manages short-form video posts with cover
 *              image, audience restriction, and interaction settings via the Graph API.
 * @layer infrastructure
 */
import { FacebookApiClient, FacebookCredentials } from "../apiClient.js";
import { createLogger } from "@observability/logger";
import { guardedFetch } from "@packages/egress";

const logger = createLogger("provider:facebook:reels");

export interface FacebookReelOptions {
  videoUrl: string;
  description?: string;
  coverImageUrl?: string;
  audienceRestriction?: "public" | "friends" | "only_me";
  allowComments?: boolean;
  allowSharing?: boolean;
  allowRemixing?: boolean;
  locationTag?: {
    placeId: string;
    placeName?: string;
  };
  hashtags?: string[];
  mentions?: Array<{
    userId: string;
    username: string;
  }>;
  musicTrack?: {
    trackId: string;
    startTime?: number; // in seconds
    duration?: number; // in seconds
  };
  effects?: Array<{
    effectId: string;
    effectName: string;
  }>;
  scheduledPublishTime?: Date;
  crossPostToInstagram?: boolean;
}

export interface FacebookReelResponse {
  id: string;
  permalink: string;
  createdTime: string;
  description?: string;
  videoId: string;
  thumbnailUrl?: string;
  status: "processing" | "ready" | "error";
  duration?: number;
  insights?: {
    views?: number;
    likes?: number;
    comments?: number;
    shares?: number;
    reach?: number;
    impressions?: number;
    saves?: number;
    profileVisits?: number;
  };
}

export interface FacebookReelTrending {
  hashtags: Array<{
    hashtag: string;
    usage: number;
    trend: "rising" | "stable" | "falling";
  }>;
  audioTracks: Array<{
    trackId: string;
    trackName: string;
    artist: string;
    usage: number;
  }>;
  effects: Array<{
    effectId: string;
    effectName: string;
    usage: number;
  }>;
}

export class FacebookReelsApi {
  private apiClient: FacebookApiClient;

  constructor(credentials: FacebookCredentials) {
    this.apiClient = new FacebookApiClient(credentials);
  }

  /**
   * @method createReel
   * @description Uploads the video (resumable upload above 50 MB), uploads the cover image as
   *   unpublished media when one is given, then creates the reel with a POST to the page's
   *   `/video_reels` edge. The description carries the hashtags and the mentions as text; the
   *   audience, interaction flags, place, music, effects and scheduled time are sent when set.
   *   A scheduled time marks the reel as unpublished. When cross-posting is requested and the
   *   credentials carry an Instagram business account, a failed Instagram request is logged
   *   and does not fail the call.
   * @param options - The video URL and the optional description, cover, audience, interaction
   *   flags, location, hashtags, mentions, music, effects, schedule and cross-post flag
   * @returns The reel id, its permalink (a facebook.com reel URL when the response has none),
   *   a creation time taken from the local clock, the uploaded video id, and the status
   *   `processing`; the promise rejects when an upload or the reel request fails.
   */
  async createReel(options: FacebookReelOptions): Promise<FacebookReelResponse> {
    // First upload the video
    const videoUpload = await this.uploadReelVideo(options.videoUrl, options.description);

    // Upload cover image if provided
    let coverImageId: string | undefined;
    if (options.coverImageUrl) {
      const coverUpload = await this.apiClient.uploadUnpublishedMedia(
        options.coverImageUrl,
        "photo"
      );
      coverImageId = coverUpload.id;
    }

    // Prepare reel data
    const reelData: Record<string, unknown> = {
      video_id: videoUpload.id,
      description: this.buildDescription(options),
    };

    // Add cover image
    if (coverImageId) {
      reelData.thumb = coverImageId;
    }

    // Add privacy settings
    if (options.audienceRestriction) {
      reelData.privacy = this.mapAudienceRestriction(options.audienceRestriction);
    }

    // Add interaction settings
    if (options.allowComments !== undefined) {
      reelData.allow_comments = options.allowComments;
    }
    if (options.allowSharing !== undefined) {
      reelData.allow_sharing = options.allowSharing;
    }
    if (options.allowRemixing !== undefined) {
      reelData.allow_remix = options.allowRemixing;
    }

    // Add location tag
    if (options.locationTag) {
      reelData.place = options.locationTag.placeId;
    }

    // Add music track
    if (options.musicTrack) {
      reelData.audio_story_wave_animation_handle = options.musicTrack.trackId;
      if (options.musicTrack.startTime !== undefined) {
        reelData.audio_start_time_ms = options.musicTrack.startTime * 1000;
      }
      if (options.musicTrack.duration !== undefined) {
        reelData.audio_duration_ms = options.musicTrack.duration * 1000;
      }
    }

    // Add effects
    if (options.effects?.length) {
      reelData.composer_effects = options.effects.map((effect) => effect.effectId);
    }

    // Add scheduled publish time
    if (options.scheduledPublishTime) {
      reelData.scheduled_publish_time = Math.floor(options.scheduledPublishTime.getTime() / 1000);
      reelData.published = false;
    }

    // Create the reel
    const response = await this.apiClient.makeApiRequest(
      `/${this.apiClient.credentials.pageId}/video_reels`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(reelData),
      }
    );

    const result = await response.json();

    // Cross-post to Instagram if requested
    if (options.crossPostToInstagram && this.apiClient.credentials.instagramBusinessAccountId) {
      await this.crossPostToInstagram(result.id, options);
    }

    return {
      id: result.id,
      permalink: result.permalink_url || `https://www.facebook.com/reel/${result.id}`,
      createdTime: new Date().toISOString(),
      ...(options.description && { description: options.description }),
      videoId: videoUpload.id,
      status: "processing" as const,
    };
  }

  /**
   * Upload video specifically for Reels with optimization
   */
  private async uploadReelVideo(
    videoUrl: string,
    description?: string
  ): Promise<{ id: string; uploadSessionId?: string }> {
    // For large videos, use resumable upload
    const videoResponse = await guardedFetch(videoUrl);
    const videoSize = parseInt(videoResponse.headers.get("content-length") || "0");

    if (videoSize > 50 * 1024 * 1024) {
      // 50MB threshold for resumable upload
      return this.uploadLargeVideo(videoUrl, description);
    }

    // Standard upload for smaller videos
    const uploadResult = await this.apiClient.uploadMedia(videoUrl, "video", {
      published: false,
      ...(description && { caption: description }),
    });

    return {
      id: uploadResult.id,
    };
  }

  /**
   * Upload large video using resumable upload
   */
  private async uploadLargeVideo(
    videoUrl: string,
    description?: string
  ): Promise<{ id: string; uploadSessionId: string }> {
    // Step 1: Initialize upload session
    const initResponse = await this.apiClient.makeApiRequest(
      `/${this.apiClient.credentials.pageId}/videos`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          upload_phase: "start",
          file_size: await this.getFileSize(videoUrl),
          description: description,
        }),
      }
    );

    const initResult = await initResponse.json();
    const uploadSessionId = initResult.upload_session_id;

    // Step 2: Upload video chunks
    const videoResponse = await guardedFetch(videoUrl);
    const videoBuffer = await videoResponse.arrayBuffer();
    const chunkSize = 4 * 1024 * 1024; // 4MB chunks
    let offset = 0;

    while (offset < videoBuffer.byteLength) {
      const chunk = videoBuffer.slice(offset, offset + chunkSize);

      const formData = new FormData();
      formData.append("upload_phase", "transfer");
      formData.append("upload_session_id", uploadSessionId);
      formData.append("start_offset", offset.toString());
      formData.append("video_file_chunk", new Blob([chunk]));

      await this.apiClient.makeApiRequest(`/${this.apiClient.credentials.pageId}/videos`, {
        method: "POST",
        body: formData,
      });

      offset += chunkSize;
    }

    // Step 3: Finalize upload
    const finalizeResponse = await this.apiClient.makeApiRequest(
      `/${this.apiClient.credentials.pageId}/videos`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          upload_phase: "finish",
          upload_session_id: uploadSessionId,
        }),
      }
    );

    const finalResult = await finalizeResponse.json();

    return {
      id: finalResult.id,
      uploadSessionId,
    };
  }

  /**
   * Get file size from URL
   */
  private async getFileSize(url: string): Promise<number> {
    const response = await guardedFetch(url, { method: "HEAD" });
    return parseInt(response.headers.get("content-length") || "0");
  }

  /**
   * Build description with hashtags and mentions
   */
  private buildDescription(options: FacebookReelOptions): string {
    let description = options.description || "";

    // Add hashtags
    if (options.hashtags?.length) {
      const hashtagString = options.hashtags
        .map((tag) => (tag.startsWith("#") ? tag : `#${tag}`))
        .join(" ");
      description += description ? ` ${hashtagString}` : hashtagString;
    }

    // Add mentions
    if (options.mentions?.length) {
      const mentionString = options.mentions.map((mention) => `@${mention.username}`).join(" ");
      description += description ? ` ${mentionString}` : mentionString;
    }

    return description;
  }

  /**
   * Map audience restriction to Facebook privacy format
   */
  private mapAudienceRestriction(restriction: string): Record<string, string> {
    switch (restriction) {
      case "public":
        return { value: "EVERYONE" };
      case "friends":
        return { value: "ALL_FRIENDS" };
      case "only_me":
        return { value: "SELF" };
      default:
        return { value: "EVERYONE" };
    }
  }

  /**
   * Cross-post reel to Instagram
   */
  private async crossPostToInstagram(reelId: string, options: FacebookReelOptions): Promise<void> {
    try {
      await this.apiClient.makeApiRequest(
        `/${this.apiClient.credentials.instagramBusinessAccountId}/media`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            media_type: "REELS",
            video_url: `https://www.facebook.com/reel/${reelId}`,
            caption: this.buildDescription(options),
          }),
        }
      );
    } catch (error) {
      logger.warn({ err: error }, "Failed to cross-post to Instagram");
    }
  }

  /**
   * @method getReelDetails
   * @description Reads a reel with a GET on its Graph API node, requesting the id, permalink,
   *   creation time, description, status, length and thumbnails.
   * @param reelId - The Graph API id of the reel
   * @returns The reel fields from the response, with the status `ready` when the API reports
   *   `ready` and `processing` otherwise; the promise rejects when the request fails.
   */
  async getReelDetails(reelId: string): Promise<FacebookReelResponse> {
    const response = await this.apiClient.makeApiRequest(
      `/${reelId}?fields=id,permalink_url,created_time,description,status,length,thumbnails`
    );

    const data = await response.json();

    return {
      id: data.id,
      permalink: data.permalink_url,
      createdTime: data.created_time,
      description: data.description,
      videoId: data.id,
      thumbnailUrl: data.thumbnails?.data?.[0]?.uri,
      status: data.status === "ready" ? "ready" : "processing",
      duration: data.length,
    };
  }

  /**
   * @method getTrendingContent
   * @description Returns the trending hashtags, audio tracks and effects for reels. The Graph
   *   API exposes no such data, so it makes no request and every list is empty.
   * @returns A trending result whose three lists are empty.
   */
  async getTrendingContent(): Promise<FacebookReelTrending> {
    // Future: Facebook Graph API does not yet provide a public trending Reels endpoint.
    // Re-evaluate when Meta exposes trend data via the Content Publishing API.
    return {
      hashtags: [],
      audioTracks: [],
      effects: [],
    };
  }

  /**
   * @method deleteReel
   * @description Deletes a reel with a DELETE on its Graph API node. A failure is logged and
   *   reported as `false` instead of being raised.
   * @param reelId - The Graph API id of the reel
   * @returns `true` when the response reports success, `false` otherwise or when the request
   *   fails.
   */
  async deleteReel(reelId: string): Promise<boolean> {
    try {
      const response = await this.apiClient.makeApiRequest(`/${reelId}`, {
        method: "DELETE",
      });

      const result = await response.json();
      return result.success === true;
    } catch (error) {
      logger.error({ err: error }, "Failed to delete reel");
      return false;
    }
  }

  /**
   * @method updateReelSettings
   * @description Updates a reel's privacy, comment permission and sharing permission with a
   *   POST on its Graph API node; only the settings that are given are sent. A failure is
   *   logged and reported as `false` instead of being raised.
   * @param reelId - The Graph API id of the reel
   * @param settings - The new privacy and the comment and sharing flags, each optional
   * @returns `true` when the response reports success, `false` otherwise or when the request
   *   fails.
   */
  async updateReelSettings(
    reelId: string,
    settings: {
      privacy?: "public" | "friends" | "only_me";
      allowComments?: boolean;
      allowSharing?: boolean;
    }
  ): Promise<boolean> {
    try {
      const updateData: Record<string, unknown> = {};

      if (settings.privacy) {
        updateData.privacy = this.mapAudienceRestriction(settings.privacy);
      }

      if (settings.allowComments !== undefined) {
        updateData.allow_comments = settings.allowComments;
      }

      if (settings.allowSharing !== undefined) {
        updateData.allow_sharing = settings.allowSharing;
      }

      const response = await this.apiClient.makeApiRequest(`/${reelId}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(updateData),
      });

      const result = await response.json();
      return result.success === true;
    } catch (error) {
      logger.error({ err: error }, "Failed to update reel settings");
      return false;
    }
  }
}
