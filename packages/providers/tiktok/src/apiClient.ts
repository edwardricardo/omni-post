/**
 * @file apiClient.ts
 * @description TikTok API client: reads the user's profile and video list, publishes a video
 *              or a photo post, and refreshes the access token, each call behind the
 *              circuit breaker of the TikTok operations.
 * @layer infrastructure
 */
import {
  createExternalApiCircuitBreaker,
  hashCallScope,
  ANALYTICS_CB_OPTIONS,
} from "@adapters/external-apis";
import { ProviderError } from "@providers/shared";
import * as client from "prom-client";
import axios from "axios";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:tiktok:api-client");
import FormData from "form-data";

// Re-export shared types so existing consumers can continue importing from here
export type {
  TikTokCredentials,
  TikTokVideoUploadRequest,
  TikTokUploadResponse,
  TikTokUserInfoResponse,
  TikTokVideoListResponse,
} from "./tiktokTypes.js";

import type {
  TikTokCredentials,
  TikTokVideoUploadRequest,
  TikTokUploadResponse,
  TikTokUserInfoResponse,
  TikTokVideoListResponse,
} from "./tiktokTypes.js";

// Global registry for circuit breaker metrics
const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);

const TIKTOK_BASE_URL = "https://open.tiktokapis.com/v2";

export class TikTokApiClient {
  private credentials: TikTokCredentials;

  constructor(credentials: TikTokCredentials) {
    this.credentials = credentials;
  }

  /**
   * @method validateCredentials
   * @description Reads the user's profile from the user info endpoint with the stored access
   *   token. A response that carries an error code is raised as an external-service error. The
   *   profile is cached per credential for five minutes.
   * @returns The user's profile
   */
  async validateCredentials(): Promise<TikTokUserInfoResponse> {
    const apiCall = async (): Promise<TikTokUserInfoResponse> => {
      const response = await axios.post(
        `${TIKTOK_BASE_URL}/user/info/`,
        {
          open_id: this.credentials.openId,
          fields: [
            "open_id",
            "union_id",
            "avatar_url",
            "display_name",
            "follower_count",
            "following_count",
            "likes_count",
            "video_count",
            "profile_deep_link",
          ],
        },
        {
          headers: {
            Authorization: `Bearer ${this.credentials.accessToken}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (response.data.error?.code) {
        throw ProviderError.externalService(
          "tiktok",
          `TikTok API error: ${response.data.error.code} - ${response.data.error.message}`
        );
      }

      const user = response.data.data.user;

      return {
        openId: user.open_id,
        unionId: user.union_id,
        avatarUrl: user.avatar_url,
        displayName: user.display_name,
        followerCount: user.follower_count || 0,
        followingCount: user.following_count || 0,
        likesCount: user.likes_count || 0,
        videoCount: user.video_count || 0,
        profileDeepLink: user.profile_deep_link,
      };
    };

    return circuitBreaker.call("tiktok-api", "validate-credentials", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      cacheTtl: 300000,
      // PII (account profile): scope by the credential so account B never
      // receives account A's cached profile or shares A's breaker instance.
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method uploadVideo
   * @description Publishes a video in four steps: initialises the upload, downloads the video
   *   from its URL, uploads it to the upload URL TikTok returned, and publishes it. A step whose
   *   response carries an error code or a status other than 200 is raised as an
   *   external-service error. Never cached and never answered by a fallback.
   * @param request - The description, the video URL, the privacy and the interaction switches
   * @returns The share id, share URL and unique id of the published video
   */
  async uploadVideo(request: TikTokVideoUploadRequest): Promise<TikTokUploadResponse> {
    const apiCall = async (): Promise<TikTokUploadResponse> => {
      // Step 1: Initialize video upload
      const initResponse = await axios.post(
        `${TIKTOK_BASE_URL}/post/publish/video/init/`,
        {
          post_info: {
            title: request.description.substring(0, 150), // TikTok title limit
            privacy_level: request.privacy.toUpperCase(),
            disable_duet: request.disableDuet || false,
            disable_comment: request.disableComment || false,
            disable_stitch: request.disableStitch || false,
            video_cover_timestamp_ms: 1000,
          },
          source_info: {
            source: "FILE_UPLOAD",
            video_size: 0, // Will be set when we get the actual file
            chunk_size: 10485760, // 10MB chunks
            total_chunk_count: 1,
          },
        },
        {
          headers: {
            Authorization: `Bearer ${this.credentials.accessToken}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (initResponse.data.error?.code) {
        throw ProviderError.externalService(
          "tiktok",
          `TikTok init error: ${initResponse.data.error.code} - ${initResponse.data.error.message}`
        );
      }

      const publishId = initResponse.data.data.publish_id;
      const uploadUrl = initResponse.data.data.upload_url;

      // Step 2: Fetch the video file
      const videoResponse = await axios.get(request.videoUrl, {
        responseType: "stream",
        timeout: 60000, // 60 seconds for video download
      });

      if (videoResponse.status !== 200) {
        throw ProviderError.externalService(
          "tiktok",
          `Failed to fetch video: ${videoResponse.status} ${videoResponse.statusText}`
        );
      }

      // Step 3: Upload video to TikTok's CDN
      const formData = new FormData();
      formData.append("video", videoResponse.data);

      const uploadResponse = await axios.put(uploadUrl, formData, {
        headers: {
          ...formData.getHeaders(),
          "Content-Type": "video/mp4",
        },
        timeout: 300000, // 5 minutes for video upload
      });

      if (uploadResponse.status !== 200) {
        throw ProviderError.externalService(
          "tiktok",
          `Video upload failed: ${uploadResponse.status}`
        );
      }

      // Step 4: Confirm upload and publish
      const publishResponse = await axios.post(
        `${TIKTOK_BASE_URL}/post/publish/`,
        {
          post_id: publishId,
        },
        {
          headers: {
            Authorization: `Bearer ${this.credentials.accessToken}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (publishResponse.data.error?.code) {
        throw ProviderError.externalService(
          "tiktok",
          `TikTok publish error: ${publishResponse.data.error.code} - ${publishResponse.data.error.message}`
        );
      }

      return {
        shareId: publishResponse.data.data.share_id,
        shareUrl: publishResponse.data.data.share_url,
        uniqueId: publishResponse.data.data.unique_id,
      };
    };

    return circuitBreaker.call("tiktok-api", "upload-video", apiCall, [], {
      timeout: 360000, // 6 minutes for complete video upload process
      errorThresholdPercentage: 70,
      resetTimeout: 120000,
      maxRetries: 2,
      baseDelay: 5000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false, // Don't cache video uploads
      fallbackEnabled: false, // Video uploads shouldn't fallback
      // Write op (stays uncached): STATE-only partition (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method getUserInfo
   * @description Reads the user's profile, the source of the adapter's account analytics,
   *   through the same call as `validateCredentials`.
   * @returns The user's profile
   */
  async getUserInfo(): Promise<TikTokUserInfoResponse> {
    return this.validateCredentials(); // Reuse the same endpoint
  }

  /**
   * @method getUserVideos
   * @description Reads one page of the user's videos, at most 20, cached per credential and
   *   page. The fallback the breaker is given answers an empty page.
   * @param cursor - The position of the page, 0 for the first
   * @param maxCount - The number of videos asked for, capped at 20
   * @returns The videos of the page, the next cursor and whether more exist
   */
  async getUserVideos(cursor = 0, maxCount = 20): Promise<TikTokVideoListResponse> {
    const apiCall = async (): Promise<TikTokVideoListResponse> => {
      const response = await axios.post(
        `${TIKTOK_BASE_URL}/video/list/`,
        {
          open_id: this.credentials.openId,
          cursor,
          max_count: Math.min(maxCount, 20), // TikTok max is 20 per request
          fields: [
            "id",
            "title",
            "video_description",
            "duration",
            "cover_image_url",
            "share_url",
            "create_time",
            "like_count",
            "comment_count",
            "share_count",
            "view_count",
          ],
        },
        {
          headers: {
            Authorization: `Bearer ${this.credentials.accessToken}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (response.data.error?.code) {
        throw ProviderError.externalService(
          "tiktok",
          `TikTok video list error: ${response.data.error.code} - ${response.data.error.message}`
        );
      }

      const data = response.data.data;

      return {
        videos:
          data.videos?.map((video: Record<string, unknown>) => ({
            id: video.id,
            title: video.title || video.video_description || "",
            videoUrl: video.embed_link || "",
            coverImageUrl: video.cover_image_url,
            shareUrl: video.share_url,
            createTime: video.create_time,
            likeCount: video.like_count || 0,
            commentCount: video.comment_count || 0,
            shareCount: video.share_count || 0,
            viewCount: video.view_count || 0,
          })) || [],
        cursor: data.cursor || 0,
        hasMore: data.has_more || false,
      };
    };

    const fallbackResponse: TikTokVideoListResponse = {
      videos: [],
      cursor: 0,
      hasMore: false,
    };

    const fallback = async (): Promise<TikTokVideoListResponse> => {
      logger.warn("Using fallback response for TikTok Video List");
      return fallbackResponse;
    };

    return circuitBreaker.call("tiktok-api", "get-user-videos", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...ANALYTICS_CB_OPTIONS,
      // PII (account videos): scope by credential + pagination window so
      // distinct pages never collide and no cross-tenant sharing.
      cacheKeyDiscriminant: hashCallScope(this.credentials, cursor, maxCount),
      fallback,
    });
  }

  /**
   * @method publishPhotoPost
   * @description Creates a photo post (carousel) on TikTok using the Content Posting API.
   *              Supports up to 35 images per post.
   * @param params - Photo post configuration (description, imageUrls, privacy)
   * @returns The publish id as share id and unique id, with an empty share URL
   */
  async publishPhotoPost(params: {
    description: string;
    imageUrls: string[];
    privacy: "PUBLIC_TO_EVERYONE" | "MUTUAL_FOLLOW_FRIENDS" | "FOLLOWER_OF_CREATOR" | "SELF_ONLY";
    disableComment?: boolean;
  }): Promise<TikTokUploadResponse> {
    const apiCall = async (): Promise<TikTokUploadResponse> => {
      const response = await axios.post(
        `${TIKTOK_BASE_URL}/post/publish/content/init/`,
        {
          post_info: {
            title: params.description.substring(0, 150),
            description: params.description,
            privacy_level: params.privacy,
            disable_comment: params.disableComment || false,
          },
          source_info: {
            source: "PULL_FROM_URL",
            photo_cover_index: 0,
            photo_images: params.imageUrls,
          },
          media_type: "PHOTO",
        },
        {
          headers: {
            Authorization: `Bearer ${this.credentials.accessToken}`,
            "Content-Type": "application/json",
          },
        }
      );

      if (response.data.error?.code) {
        throw ProviderError.externalService(
          "tiktok",
          `TikTok photo post error: ${response.data.error.code} - ${response.data.error.message}`
        );
      }

      return {
        shareId: response.data.data.publish_id,
        shareUrl: "",
        uniqueId: response.data.data.publish_id,
      };
    };

    return circuitBreaker.call("tiktok-api", "publish-photo-post", apiCall, [], {
      timeout: 60000,
      errorThresholdPercentage: 70,
      resetTimeout: 120000,
      maxRetries: 2,
      baseDelay: 3000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE-only partition (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method getCircuitBreakerStatus
   * @description Reports the state of every breaker the module's circuit breaker holds.
   * @returns The status of each breaker, keyed by `service:operation`, with the credential's
   *   partition appended where the breaker is partitioned
   */
  getCircuitBreakerStatus(): Record<string, unknown> {
    return circuitBreaker.getAllStatuses();
  }

  /**
   * @method getMetricsRegistry
   * @description Gives the Prometheus registry the module's circuit breaker records into.
   * @returns The registry shared by every instance of the client
   */
  static getMetricsRegistry(): client.Registry {
    return registry;
  }

  /**
   * @method clearCache
   * @description Drops every response the module's circuit breaker holds in its in-process
   *   cache: given a service and no operation, the breaker clears its whole cache.
   */
  clearCache(): void {
    circuitBreaker.clearCache("tiktok-api");
  }

  /**
   * @method forceCircuitBreakerOpen
   * @description Opens every breaker of one TikTok operation, each credential's partition
   *   included.
   * @param operation - The operation whose breakers open, such as `upload-video`
   * @returns Whether at least one breaker of that operation existed and was opened
   */
  forceCircuitBreakerOpen(operation: string): boolean {
    return circuitBreaker.forceOpen("tiktok-api", operation);
  }

  /**
   * @method forceCircuitBreakerClose
   * @description Closes every breaker of one TikTok operation, each credential's partition
   *   included.
   * @param operation - The operation whose breakers close, such as `upload-video`
   * @returns Whether at least one breaker of that operation existed and was closed
   */
  forceCircuitBreakerClose(operation: string): boolean {
    return circuitBreaker.forceClose("tiktok-api", operation);
  }

  /**
   * @method refreshToken
   * @description Posts a refresh grant to the OAuth token endpoint with the client key and
   *   secret, sending the stored access token as the refresh token, and stores the access token
   *   it answers. A response that carries an error code is raised as an unauthorized error.
   * @returns The new access token
   */
  async refreshToken(): Promise<string> {
    const response = await axios.post("https://open.tiktokapis.com/v2/oauth/token/", {
      client_key: this.credentials.clientKey,
      client_secret: this.credentials.clientSecret,
      grant_type: "refresh_token",
      refresh_token: this.credentials.accessToken, // In TikTok, the access token acts as refresh token
    });

    if (response.data.error?.code) {
      throw ProviderError.unauthorized(
        "tiktok",
        `TikTok token refresh error: ${response.data.error.code} - ${response.data.error.message}`
      );
    }

    const newAccessToken = response.data.data.access_token;
    this.credentials.accessToken = newAccessToken;
    return newAccessToken;
  }
}
