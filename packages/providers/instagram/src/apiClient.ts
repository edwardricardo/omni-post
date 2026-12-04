/**
 * @file apiClient.ts
 * @description Instagram Graph API client wrapping authenticated HTTP calls for media container
 *              creation, publishing, insights, and comment moderation with circuit breaker protection.
 * @layer infrastructure
 */
import {
  createExternalApiCircuitBreaker,
  hashCallScope,
  ANALYTICS_CB_OPTIONS,
  METADATA_CB_OPTIONS,
  type ExternalApiOptions,
} from "@adapters/external-apis";
import { isOk as _isOk, isErr, unwrap, AppError, type Result as _Result } from "@shared/types";
import client from "prom-client";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:instagram:api-client");

export interface InstagramCredentials {
  accessToken: string;
  userId: string;
  pageId?: string;
  appId?: string;
  appSecret?: string;
  [key: string]: string | undefined;
}

export interface InstagramMediaContainer {
  id: string;
  status: "IN_PROGRESS" | "FINISHED" | "ERROR";
  status_code?: string;
}

export interface InstagramMediaResponse {
  id: string;
  caption?: string;
  media_type: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM";
  media_url?: string;
  permalink: string;
  timestamp: string;
  like_count?: number;
  comments_count?: number;
  reach?: number;
  impressions?: number;
}

export interface InstagramUserResponse {
  id: string;
  username: string;
  name?: string;
  profile_picture_url?: string;
  followers_count?: number;
  follows_count?: number;
  media_count?: number;
  biography?: string;
  website?: string;
  account_type: "BUSINESS" | "CREATOR" | "PERSONAL";
}

export interface InstagramInsightsResponse {
  data: Array<{
    name: string;
    period: string;
    values: Array<{
      value: number;
      end_time: string;
    }>;
    title: string;
    description: string;
  }>;
}

export interface InstagramCarouselItemData {
  media_type: "IMAGE" | "VIDEO";
  media_url: string;
}

export interface InstagramStoryData {
  media_type: "STORIES";
  media_url: string;
  story_duration?: number; // Duration in seconds for video stories
}

// Global registry for circuit breaker metrics
const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);

export class InstagramApiClient {
  private credentials: InstagramCredentials;
  private baseUrl = "https://graph.facebook.com/v23.0";

  constructor(credentials: InstagramCredentials) {
    this.credentials = credentials;
  }

  private getHeaders(includeContentType = true): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.credentials.accessToken}`,
    };

    if (includeContentType) {
      headers["Content-Type"] = "application/json";
    }

    return headers;
  }

  private async makeRequest<T>(
    operation: string,
    url: string,
    options: RequestInit = {},
    fallbackResponse?: T
  ): Promise<T> {
    const apiCall = async (): Promise<T> => {
      const response = await fetch(url, {
        ...options,
        headers: {
          ...this.getHeaders(),
          ...options.headers,
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        let errorData;
        try {
          errorData = JSON.parse(errorText);
        } catch {
          errorData = { error: { message: errorText } };
        }

        const error = new Error(
          `Instagram API Error: ${response.status} ${response.statusText} - ${
            errorData.error?.message || errorText
          }`
        );
        (error as unknown as Record<string, unknown>).status = response.status;
        (error as unknown as Record<string, unknown>).statusText = response.statusText;
        (error as unknown as Record<string, unknown>).errorData = errorData;
        throw error;
      }

      return response.json() as Promise<T>;
    };

    const fallback = fallbackResponse
      ? async (): Promise<T> => {
          logger.warn({ operation }, "Using fallback response for Instagram API");
          return fallbackResponse;
        }
      : undefined;

    // Select opt-in fallback preset by operation classification.
    // Writes (publish-media, create-container, create-*-container) inherit the
    // fail-fast default — no fallback opts. validate-token is auth-gating so
    // also fail-fast (Decision b). Reads get ANALYTICS or METADATA presets.
    let fallbackOpts: Partial<ExternalApiOptions> = {};
    switch (operation) {
      case "get-insights":
      case "get-user-info":
        fallbackOpts = ANALYTICS_CB_OPTIONS;
        break;
      case "publish-media":
      case "create-container":
      case "create-stories-container":
      case "create-reels-container":
      case "validate-token":
        // Fail-fast: no fallback opts (default fallbackEnabled:false applies)
        break;
      default:
        // Pure metadata / list reads
        fallbackOpts = METADATA_CB_OPTIONS;
    }

    return circuitBreaker.call("instagram-api", operation, apiCall, [], {
      timeout: 30000, // 30 seconds for Instagram API calls
      errorThresholdPercentage: 60, // Higher threshold for social media APIs
      resetTimeout: 60000, // 1 minute reset
      maxRetries: 3,
      baseDelay: 2000, // 2 seconds base delay
      maxDelay: 30000, // 30 seconds max delay
      jitterEnabled: true,
      cacheEnabled: operation === "validate-token", // Cache token validation
      cacheTtl: 300000, // 5 minutes cache for token validation
      // Fold the credential AND the operation + full request URL (which carries the
      // target resource id) so account B never receives account A's cached
      // validate-token payload and distinct resources never collide. The breaker's
      // generic dispatcher runs each call's OWN closure, so even when two accounts
      // resolve to the same shared breaker key the CURRENT caller's closure — never
      // an earlier caller's — is what executes; the discriminant only scopes the L1
      // cache and the per-tenant circuit STATE. Reads stay per-tenant cached.
      cacheKeyDiscriminant: hashCallScope(this.credentials, operation, url),
      ...fallbackOpts,
      ...(fallback ? { fallback } : {}),
    });
  }

  /**
   * @method validateCredentials
   * @description Validates the access token by reading the account's profile.
   * @returns The account's profile, with its account type
   */
  async validateCredentials(): Promise<InstagramUserResponse> {
    const url = `${this.baseUrl}/${this.credentials.userId}?fields=id,username,name,profile_picture_url,followers_count,follows_count,media_count,biography,website,account_type&access_token=${this.credentials.accessToken}`;

    return this.makeRequest<InstagramUserResponse>("validate-token", url, {
      method: "GET",
    });
  }

  /**
   * @method createStoriesContainer
   * @description Creates a Stories media container for an image or a video.
   * @param mediaUrl - Public URL of the image or video
   * @param mediaType - IMAGE (the default) or VIDEO
   * @returns The created container
   */
  async createStoriesContainer(
    mediaUrl: string,
    mediaType: "IMAGE" | "VIDEO" = "IMAGE"
  ): Promise<InstagramMediaContainer> {
    const url = `${this.baseUrl}/${this.credentials.userId}/media`;

    const body: Record<string, string> = {
      media_type: "STORIES",
      [mediaType === "VIDEO" ? "video_url" : "image_url"]: mediaUrl,
      access_token: this.credentials.accessToken,
    };

    return this.makeRequest<InstagramMediaContainer>("create-stories-container", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  }

  /**
   * @method createMediaContainer
   * @description Creates a media container for a single image or video post.
   * @param mediaUrl - Public URL of the image or video
   * @param caption - The post's caption; an empty one is left out
   * @param mediaType - IMAGE (the default) or VIDEO
   * @returns The created container
   */
  async createMediaContainer(
    mediaUrl: string,
    caption?: string,
    mediaType: "IMAGE" | "VIDEO" = "IMAGE"
  ): Promise<InstagramMediaContainer> {
    const url = `${this.baseUrl}/${this.credentials.userId}/media`;

    const body: Record<string, string> = {
      media_type: mediaType,
      media_url: mediaUrl,
      access_token: this.credentials.accessToken,
    };

    if (caption) {
      body.caption = caption;
    }

    return this.makeRequest<InstagramMediaContainer>("create-container", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  }

  /**
   * @method createReelsContainer
   * @description Creates a Reels media container for a video.
   * @param videoUrl - Public URL of the video
   * @param caption - The reel's caption; an empty one is left out
   * @param shareToFeed - Whether the reel also appears in the main feed (default true)
   * @param enableRemixing - The caller's intent only: remixing is an account setting the API does
   *   not take per post
   * @returns The created container
   */
  async createReelsContainer(
    videoUrl: string,
    caption?: string,
    shareToFeed: boolean = true,
    enableRemixing: boolean = true
  ): Promise<InstagramMediaContainer> {
    const url = `${this.baseUrl}/${this.credentials.userId}/media`;

    const body: Record<string, string> = {
      media_type: "REELS",
      video_url: videoUrl,
      share_to_feed: String(shareToFeed), // Share to main feed and Reels tab
      access_token: this.credentials.accessToken,
    };

    if (caption) {
      body.caption = caption;
    }

    // Note: Remixing is controlled by account settings, but we can set the intention
    if (!enableRemixing) {
      // This would be handled at the account level in the Instagram app
      // API doesn't directly control remixing per post
    }

    return this.makeRequest<InstagramMediaContainer>("create-reels-container", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  }

  /**
   * @method createCarouselContainer
   * @description Creates one child container per item, then the carousel container that holds
   *              them.
   * @param items - The carousel's images and videos, in order
   * @param caption - The carousel's caption; an empty one is left out
   * @returns The carousel container
   */
  async createCarouselContainer(
    items: InstagramCarouselItemData[],
    caption?: string
  ): Promise<InstagramMediaContainer> {
    // First, create individual media containers for each item
    const childContainers: string[] = [];

    for (const item of items) {
      const childContainer = await this.createMediaContainer(
        item.media_url,
        undefined, // No caption on individual items
        item.media_type
      );
      childContainers.push(childContainer.id);
    }

    // Then create the carousel container
    const url = `${this.baseUrl}/${this.credentials.userId}/media`;

    const body: Record<string, string> = {
      media_type: "CAROUSEL",
      children: childContainers.join(","),
      access_token: this.credentials.accessToken,
    };

    if (caption) {
      body.caption = caption;
    }

    return this.makeRequest<InstagramMediaContainer>("create-container", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  }

  /**
   * @method publishMedia
   * @description Publishes a media container and reads back the published media.
   * @param containerId - The container to publish
   * @returns The published media's details
   */
  async publishMedia(containerId: string): Promise<InstagramMediaResponse> {
    const url = `${this.baseUrl}/${this.credentials.userId}/media_publish`;

    const body = {
      creation_id: containerId,
      access_token: this.credentials.accessToken,
    };

    const response = await this.makeRequest<{ id: string }>("publish-media", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });

    // Get the published media details
    return this.getMediaDetails(response.id);
  }

  /**
   * @method getContainerStatus
   * @description Reads the processing status of a media container.
   * @param containerId - The container to read
   * @returns The container with its status and status code
   */
  async getContainerStatus(containerId: string): Promise<InstagramMediaContainer> {
    const url = `${this.baseUrl}/${containerId}?fields=id,status,status_code&access_token=${this.credentials.accessToken}`;

    return this.makeRequest<InstagramMediaContainer>("get-container-status", url, {
      method: "GET",
    });
  }

  /**
   * @method getMediaDetails
   * @description Reads a media object's caption, type, URL, permalink, time and counts.
   * @param mediaId - The media to read
   * @returns The media's details
   */
  async getMediaDetails(mediaId: string): Promise<InstagramMediaResponse> {
    const url = `${this.baseUrl}/${mediaId}?fields=id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count&access_token=${this.credentials.accessToken}`;

    return this.makeRequest<InstagramMediaResponse>("get-media-details", url, {
      method: "GET",
    });
  }

  /**
   * @method getUserMedia
   * @description Reads one page of the account's media.
   * @param limit - Page size (default 25)
   * @param after - Cursor of the page to read; the first page when absent
   * @returns The page of media with its paging cursors
   */
  async getUserMedia(
    limit = 25,
    after?: string
  ): Promise<{
    data: InstagramMediaResponse[];
    paging?: { cursors?: { before?: string; after?: string }; next?: string; previous?: string };
  }> {
    let url = `${this.baseUrl}/${this.credentials.userId}/media?fields=id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count&limit=${limit}&access_token=${this.credentials.accessToken}`;

    if (after) {
      url += `&after=${after}`;
    }

    return this.makeRequest<{
      data: InstagramMediaResponse[];
      paging?: { cursors?: { before?: string; after?: string }; next?: string; previous?: string };
    }>("get-user-media", url, {
      method: "GET",
    });
  }

  /**
   * @method getMediaInsights
   * @description Reads the insights of one media object. When the breaker answers with its
   *              fallback, every metric reads zero.
   * @param mediaId - The media to read
   * @param metrics - Metric names (default impressions, reach and engagement)
   * @returns The insights, one entry per metric
   */
  async getMediaInsights(
    mediaId: string,
    metrics: string[] = ["impressions", "reach", "engagement"]
  ): Promise<InstagramInsightsResponse> {
    const url = `${this.baseUrl}/${mediaId}/insights?metric=${metrics.join(",")}&access_token=${this.credentials.accessToken}`;

    const fallbackResponse: InstagramInsightsResponse = {
      data: metrics.map((metric) => ({
        name: metric,
        period: "lifetime",
        values: [{ value: 0, end_time: new Date().toISOString() }],
        title: metric.charAt(0).toUpperCase() + metric.slice(1),
        description: `${metric} data`,
      })),
    };

    return this.makeRequest<InstagramInsightsResponse>(
      "get-insights",
      url,
      { method: "GET" },
      fallbackResponse
    );
  }

  /**
   * @method getUserInsights
   * @description Reads the account's insights for a period and an optional window. When the
   *              breaker answers with its fallback, every metric reads zero.
   * @param metrics - Metric names (default impressions, reach and profile_views)
   * @param period - day, week or days_28 (the default)
   * @param since - Start of the window
   * @param until - End of the window
   * @returns The insights, one entry per metric
   */
  async getUserInsights(
    metrics: string[] = ["impressions", "reach", "profile_views"],
    period: "day" | "week" | "days_28" = "days_28",
    since?: Date,
    until?: Date
  ): Promise<InstagramInsightsResponse> {
    let url = `${this.baseUrl}/${this.credentials.userId}/insights?metric=${metrics.join(",")}&period=${period}&access_token=${this.credentials.accessToken}`;

    if (since) {
      url += `&since=${Math.floor(since.getTime() / 1000)}`;
    }
    if (until) {
      url += `&until=${Math.floor(until.getTime() / 1000)}`;
    }

    const fallbackResponse: InstagramInsightsResponse = {
      data: metrics.map((metric) => ({
        name: metric,
        period,
        values: [{ value: 0, end_time: new Date().toISOString() }],
        title: metric.charAt(0).toUpperCase() + metric.slice(1),
        description: `${metric} data`,
      })),
    };

    return this.makeRequest<InstagramInsightsResponse>(
      "get-insights",
      url,
      { method: "GET" },
      fallbackResponse
    );
  }

  /**
   * @method uploadMediaToHost
   * @description Uploads media to S3 storage, because the Instagram API takes media only from a
   *              publicly accessible URL.
   * @param mediaBuffer - The media's bytes
   * @param mediaType - The media's MIME type, which also picks the file's extension
   * @returns The uploaded media's URL
   */
  async uploadMediaToHost(mediaBuffer: ArrayBuffer, mediaType: string): Promise<string> {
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

    const mediaCall = async (): Promise<string> => {
      const storageAdapter = createS3StorageAdapter(s3Config);

      // Generate filename based on media type
      const extension = mediaType.includes("video")
        ? "mp4"
        : mediaType.includes("image")
          ? "jpg"
          : "bin";
      const filename = `instagram-media-${Date.now()}.${extension}`;

      // Generate presigned upload URL
      const signatureResult = await storageAdapter.generateUploadSignature(filename, mediaType);

      if (isErr(signatureResult)) {
        throw AppError.externalService(
          "s3",
          `Failed to generate upload signature: ${signatureResult.error}`
        );
      }

      const signature = unwrap(signatureResult);

      // Upload media to S3 using presigned POST
      const formData = new FormData();

      // Add all required fields from the signature
      Object.entries(signature.fields).forEach(([key, value]) => {
        formData.append(key, value);
      });

      // Add the media file as the last field
      const mediaBlob = new Blob([mediaBuffer], { type: mediaType });
      formData.append("file", mediaBlob);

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

      // Construct the final media URL
      const mediaUrl = `${signature.url}${signature.fields.key}`;
      return mediaUrl;
    };

    return circuitBreaker.call("media-upload", "upload", mediaCall, [], {
      timeout: 120000, // 2 minutes for media upload
      maxRetries: 2,
      baseDelay: 2000,
      maxDelay: 10000,
      jitterEnabled: true,
      // Write op (uncached by default): scope circuit STATE per credential +
      // media type/size (W-1/D2b). Under the generic dispatcher (D8) each call
      // runs its OWN closure, so two same-type/same-size uploads that collide on
      // this discriminant only SHARE a STATE partition (a benign availability
      // nuance) — they never return each other's media URL. A per-upload content
      // digest is deliberately NOT folded in: hashing multi-MB buffers on every
      // upload is not justified for a benign STATE collision now that D8 closes
      // the wrong-media (bound-closure) vector.
      cacheKeyDiscriminant: hashCallScope(this.credentials, mediaType, mediaBuffer.byteLength),
    });
  }

  /**
   * @method getMediaComments
   * @description Fetches comments on a media object via GET /{media-id}/comments.
   *              Requires instagram_manage_comments scope.
   * @param mediaId - The Instagram media ID
   * @param limit - Max comments per page (default 50)
   * @param after - Cursor for pagination
   * @returns The page of comments, each with its replies, and the paging cursor
   */
  async getMediaComments(
    mediaId: string,
    limit: number = 50,
    after?: string
  ): Promise<{
    data: Array<{
      id: string;
      text: string;
      username: string;
      timestamp: string;
      replies?: { data: Array<{ id: string; text: string; username: string; timestamp: string }> };
    }>;
    paging?: { cursors?: { after?: string }; next?: string };
  }> {
    let url =
      `${this.baseUrl}/${mediaId}/comments` +
      `?fields=id,text,username,timestamp,replies{id,text,username,timestamp}` +
      `&limit=${Math.min(limit, 50)}` +
      `&access_token=${this.credentials.accessToken}`;

    if (after) {
      url += `&after=${encodeURIComponent(after)}`;
    }

    return this.makeRequest("get-media-comments", url, { method: "GET" });
  }

  /**
   * @method replyToComment
   * @description Posts a reply to a comment via POST /{comment-id}/replies.
   *              Requires instagram_manage_comments scope.
   * @param commentId - The comment ID to reply to
   * @param message - The reply text
   * @returns The id of the reply
   */
  async replyToComment(commentId: string, message: string): Promise<{ id: string }> {
    const url = `${this.baseUrl}/${commentId}/replies`;

    const body = {
      message,
      access_token: this.credentials.accessToken,
    };

    return this.makeRequest<{ id: string }>("reply-to-comment", url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
    });
  }

  /**
   * @method getCircuitBreakerStatus
   * @description Returns the current state of all Instagram API circuit breakers.
   * @returns Each breaker's status, by its key
   */
  getCircuitBreakerStatus(): Record<string, unknown> {
    return circuitBreaker.getAllStatuses();
  }

  /**
   * @method getMetricsRegistry
   * @description Returns the registry that holds the client's circuit breaker metrics, for
   *              monitoring.
   * @returns The metrics registry
   */
  static getMetricsRegistry(): client.Registry {
    return registry;
  }

  /**
   * @method clearCache
   * @description Clears the cached responses of the client's circuit breakers.
   */
  clearCache(): void {
    circuitBreaker.clearCache("instagram-api");
    circuitBreaker.clearCache("media-upload");
  }

  /**
   * @method forceCircuitBreakerOpen
   * @description Forces the API breaker of one operation open, for tests and emergencies.
   * @param operation - The operation whose breaker opens
   * @returns Whether any breaker of that operation existed to open
   */
  forceCircuitBreakerOpen(operation: string): boolean {
    return circuitBreaker.forceOpen("instagram-api", operation);
  }

  /**
   * @method forceCircuitBreakerClose
   * @description Forces the API breaker of one operation closed, for tests and emergencies.
   * @param operation - The operation whose breaker closes
   * @returns Whether any breaker of that operation existed to close
   */
  forceCircuitBreakerClose(operation: string): boolean {
    return circuitBreaker.forceClose("instagram-api", operation);
  }
}
