/**
 * @file apiClient.ts
 * @description YouTube Data API client with circuit-breaker resilience,
 * OAuth2 token management, video upload/search/update, and channel analytics.
 * Type definitions live in apiClientTypes.ts.
 * @layer infrastructure
 */

import {
  createExternalApiCircuitBreaker,
  hashCallScope,
  ANALYTICS_CB_OPTIONS,
  METADATA_CB_OPTIONS,
} from "@adapters/external-apis";
import { ProviderError } from "@providers/shared";
import client from "prom-client";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:youtube:api-client");
import { youtube, youtube_v3 } from "@googleapis/youtube";
import { youtubeAnalytics, youtubeAnalytics_v2 } from "@googleapis/youtubeanalytics";
import { OAuth2Client } from "google-auth-library";
import { Readable } from "stream";
import { YouTubeAnalyticsService } from "./analytics.js";
import { YouTubeLiveStreamingService } from "./liveStreaming.js";
import { YouTubeCommunityService } from "./communityFeatures.js";
import { YouTubeShortsService } from "./shorts.js";
import { YouTubePlaylistManager } from "./playlistManager.js";

// Re-export all types so existing importers continue to work
export type {
  YouTubeCredentials,
  YouTubeUploadResponse,
  YouTubeVideoUploadRequest,
  YouTubeChannelResponse,
  YouTubeAnalyticsResponse,
  YouTubeContentDetails,
} from "./apiClientTypes.js";

import type {
  YouTubeCredentials,
  YouTubeUploadResponse,
  YouTubeVideoUploadRequest,
  YouTubeChannelResponse,
  YouTubeAnalyticsResponse,
  YouTubeContentDetails,
} from "./apiClientTypes.js";

// Global registry for circuit breaker metrics
const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);

export class YouTubeApiClient {
  readonly credentials: YouTubeCredentials;
  private oauth2Client: OAuth2Client;
  private youtube: youtube_v3.Youtube;
  private youtubeAnalytics: youtubeAnalytics_v2.Youtubeanalytics;

  // Enhanced services
  public readonly analytics: YouTubeAnalyticsService;
  public readonly liveStreaming: YouTubeLiveStreamingService;
  public readonly community: YouTubeCommunityService;
  public readonly shorts: YouTubeShortsService;
  public readonly playlists: YouTubePlaylistManager;

  constructor(credentials: YouTubeCredentials) {
    this.credentials = credentials;

    this.oauth2Client = new OAuth2Client(
      credentials.clientId,
      credentials.clientSecret,
      "urn:ietf:wg:oauth:2.0:oob"
    );

    this.oauth2Client.setCredentials({
      refresh_token: credentials.refreshToken,
      ...(credentials.accessToken && { access_token: credentials.accessToken }),
    });

    // No cast. The `googleapis` monolith exposed its API surface through a
    // dynamic namespace whose types did not survive contact, so every
    // construction site in this package reached for `as unknown as` to describe
    // what it was calling. The per-API packages export the factory directly and
    // typed, so those casts are deleted here and in the four sibling services.
    //
    // The casts that used to sit on individual API CALLS had a different cause
    // and are gone too: `exactOptionalPropertyTypes: true` refuses an
    // `undefined` where googleapis declares `T | null`, and `as unknown as` was
    // hiding that rather than answering it. Each call site now says which it
    // means — a conditional spread when the field is genuinely optional, and
    // `?? null` on the update paths, where omitting a key the caller did not
    // change would CLEAR it instead of leaving it alone.
    this.youtube = youtube({ version: "v3", auth: this.oauth2Client });

    this.youtubeAnalytics = youtubeAnalytics({
      version: "v2",
      auth: this.oauth2Client,
    });

    this.analytics = new YouTubeAnalyticsService(credentials);
    this.liveStreaming = new YouTubeLiveStreamingService(credentials);
    this.community = new YouTubeCommunityService(credentials);
    this.shorts = new YouTubeShortsService(credentials);
    this.playlists = new YouTubePlaylistManager(credentials);
  }

  /**
   * @method validateCredentials
   * @description Refreshes the OAuth access token, stores a new one on the credentials, then
   *   reads the configured channel with channels.list (snippet and statistics). The result is
   *   cached for five minutes per credential.
   * @returns The channel identity and counters, with "Unknown Channel" and zero defaults for
   *   missing fields; the promise rejects with a not-found provider error when the channel is
   *   absent, or with the last error when the call and every fallback fail.
   */
  async validateCredentials(): Promise<YouTubeChannelResponse> {
    const apiCall = async (): Promise<YouTubeChannelResponse> => {
      const { credentials } = await this.oauth2Client.refreshAccessToken();
      if (credentials.access_token) {
        this.oauth2Client.setCredentials(credentials);
        this.credentials.accessToken = credentials.access_token;
      }

      const response = await this.youtube.channels.list({
        part: ["snippet", "statistics"],
        id: [this.credentials.channelId],
      });

      if (!response.data.items || response.data.items.length === 0) {
        throw ProviderError.notFound("youtube", "Channel");
      }

      const channel = response.data.items[0];
      if (!channel) throw ProviderError.notFound("youtube", "Channel data");

      return {
        id: channel.id || this.credentials.channelId,
        title: channel.snippet?.title || "Unknown Channel",
        description: channel.snippet?.description || "",
        subscriberCount: parseInt(channel.statistics?.subscriberCount || "0", 10),
        videoCount: parseInt(channel.statistics?.videoCount || "0", 10),
        viewCount: parseInt(channel.statistics?.viewCount || "0", 10),
      };
    };

    return circuitBreaker.call("youtube-api", "validate-credentials", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      cacheTtl: 300000,
      // PII (channel identity): scope by the credential so channel B never
      // receives channel A's cached identity or shares A's breaker instance.
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method uploadVideo
   * @description Downloads the video from `request.videoUrl` and uploads it with videos.insert
   *   (snippet and status), declared as not made for kids, default language "en" and category
   *   "22" when none is given. The call is never cached.
   * @param request - Video URL, title, description, privacy and optional tags and category
   * @returns The created video's identity and snippet fields; the promise rejects when the
   *   download fails, the API returns no data or no video ID, or the token refresh fails.
   */
  async uploadVideo(request: YouTubeVideoUploadRequest): Promise<YouTubeUploadResponse> {
    const apiCall = async (): Promise<YouTubeUploadResponse> => {
      await this.refreshTokenIfNeeded();

      const videoResponse = await fetch(request.videoUrl);
      if (!videoResponse.ok) {
        throw ProviderError.externalService(
          "youtube",
          `Failed to fetch video: ${videoResponse.status} ${videoResponse.statusText}`
        );
      }

      const videoBuffer = await videoResponse.arrayBuffer();
      const videoStream = Readable.from(Buffer.from(videoBuffer));

      const response = await this.youtube.videos.insert({
        part: ["snippet", "status"],
        requestBody: {
          snippet: {
            title: request.title,
            description: request.description,
            // Spread, not assigned: `exactOptionalPropertyTypes` makes
            // `string[] | undefined` unassignable to googleapis' `string[] | null`,
            // and the `as unknown as` this replaces existed to hide exactly that.
            ...(request.tags !== undefined && { tags: request.tags }),
            categoryId: request.categoryId || "22",
            defaultLanguage: "en",
          },
          status: { privacyStatus: request.privacy, selfDeclaredMadeForKids: false },
        },
        media: { body: videoStream },
      });

      if (!response.data)
        throw ProviderError.externalService("youtube", "Video upload failed - no response data");
      if (!response.data.id)
        throw ProviderError.externalService(
          "youtube",
          "Video upload failed - no video ID returned"
        );

      const snippet = response.data.snippet;
      return {
        id: response.data.id,
        title: snippet?.title || request.title,
        description: snippet?.description || request.description,
        publishedAt: snippet?.publishedAt || new Date().toISOString(),
        channelId: snippet?.channelId || this.credentials.channelId,
        ...(snippet?.thumbnails?.default?.url && { thumbnailUrl: snippet.thumbnails.default.url }),
      };
    };

    return circuitBreaker.call("youtube-api", "upload-video", apiCall, [], {
      timeout: 300000,
      errorThresholdPercentage: 70,
      resetTimeout: 120000,
      maxRetries: 2,
      baseDelay: 5000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE-only partition (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method getChannelAnalytics
   * @description Reads the channel's view and comment totals from channels.list (statistics).
   *   The window arguments only scope the cache key and do not filter the statistics; likes,
   *   shares, subscribers gained and lost, and watch time are always 0.
   * @param _since - Window start, used only to scope the cache key
   * @param _until - Window end, used only to scope the cache key
   * @returns The channel analytics totals; when the breaker's fallback runs, every counter is 0.
   */
  async getChannelAnalytics(_since?: Date, _until?: Date): Promise<YouTubeAnalyticsResponse> {
    const apiCall = async (): Promise<YouTubeAnalyticsResponse> => {
      await this.refreshTokenIfNeeded();

      const response = await this.youtube.channels.list({
        part: ["statistics"],
        id: [this.credentials.channelId],
      });

      if (!response.data.items || response.data.items.length === 0) {
        throw ProviderError.notFound("youtube", "Channel (analytics)");
      }

      const channelItem = response.data.items[0];
      if (!channelItem) throw ProviderError.notFound("youtube", "Channel data (analytics)");

      const statistics = channelItem.statistics;
      return {
        views: parseInt(statistics?.viewCount || "0", 10),
        likes: 0,
        comments: parseInt(statistics?.commentCount || "0", 10),
        shares: 0,
        subscribersGained: 0,
        subscribersLost: 0,
        watchTime: 0,
      };
    };

    const fallback = async (): Promise<YouTubeAnalyticsResponse> => {
      logger.warn("Using fallback response for YouTube Analytics");
      return {
        views: 0,
        likes: 0,
        comments: 0,
        shares: 0,
        subscribersGained: 0,
        subscribersLost: 0,
        watchTime: 0,
      };
    };

    return circuitBreaker.call("youtube-api", "get-channel-analytics", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...ANALYTICS_CB_OPTIONS,
      // PII (channel analytics): scope by credential + the time window so
      // distinct ranges never collide and no cross-tenant sharing.
      cacheKeyDiscriminant: hashCallScope(this.credentials, _since?.getTime(), _until?.getTime()),
      fallback,
    });
  }

  /**
   * @method deleteVideo
   * @description Deletes a video with videos.delete after refreshing the token. The call is
   *   never cached and has no fallback.
   * @param videoId - The YouTube video ID
   * @returns `{ success: true }` once the API call resolves; the promise rejects when it fails.
   */
  async deleteVideo(videoId: string): Promise<{ success: boolean }> {
    const apiCall = async (): Promise<{ success: boolean }> => {
      await this.refreshTokenIfNeeded();
      await this.youtube.videos.delete({ id: videoId });
      return { success: true };
    };

    return circuitBreaker.call("youtube-api", "delete-video", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE + closure partition by credential + the
      // target video so deleting video B never runs video A's bound closure (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials, videoId),
    });
  }

  /**
   * @method getVideoDetails
   * @description Reads a video's snippet, statistics, content details and status with
   *   videos.list. The response is cached per credential and video.
   * @param videoId - The YouTube video ID
   * @returns The four resource parts of the video; the promise rejects with a not-found
   *   provider error when no video matches, or with the last error when the call and every
   *   fallback fail.
   */
  async getVideoDetails(videoId: string): Promise<{
    snippet: youtube_v3.Schema$VideoSnippet | null | undefined;
    statistics: youtube_v3.Schema$VideoStatistics | null | undefined;
    contentDetails: YouTubeContentDetails;
    status: youtube_v3.Schema$VideoStatus | null | undefined;
  }> {
    const apiCall = async () => {
      await this.refreshTokenIfNeeded();

      const response = await this.youtube.videos.list({
        part: ["snippet", "statistics", "contentDetails", "status"],
        id: [videoId],
      });

      if (!response.data.items || response.data.items.length === 0)
        throw ProviderError.notFound("youtube", "Video");
      const video = response.data.items[0];
      if (!video) throw ProviderError.notFound("youtube", "Video data");

      return {
        snippet: video.snippet,
        statistics: video.statistics,
        contentDetails: video.contentDetails as YouTubeContentDetails,
        status: video.status,
      };
    };

    return circuitBreaker.call("youtube-api", "get-video-details", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...METADATA_CB_OPTIONS,
      // Public-resource-by-id read: fold credential AND videoId so video X never
      // returns video Y's cached details (closes the constant-key correctness bug).
      cacheKeyDiscriminant: hashCallScope(this.credentials, videoId),
    });
  }

  /**
   * @method searchVideos
   * @description Searches with search.list, defaulting to type "video", order "relevance" and
   *   25 results; the optional channel and publication-date bounds are sent only when set. The
   *   response is cached per credential, query and options.
   * @param query - The search text
   * @param options - Optional result limit, order, date bounds, channel filter and resource type
   * @returns One entry per result, with empty strings for missing fields and a thumbnail URL
   *   only when the API gives one; the promise rejects when the API returns no data.
   */
  async searchVideos(
    query: string,
    options?: {
      maxResults?: number;
      order?: "date" | "rating" | "relevance" | "title" | "viewCount";
      publishedAfter?: Date;
      publishedBefore?: Date;
      channelId?: string;
      type?: "channel" | "playlist" | "video";
    }
  ): Promise<
    Array<{
      videoId: string;
      title: string;
      description: string;
      publishedAt: string;
      channelId: string;
      channelTitle: string;
      thumbnailUrl?: string;
    }>
  > {
    const apiCall = async () => {
      await this.refreshTokenIfNeeded();

      const response = await this.youtube.search.list({
        part: ["snippet"],
        q: query,
        type: [options?.type || "video"],
        order: options?.order || "relevance",
        maxResults: options?.maxResults || 25,
        ...(options?.channelId !== undefined && { channelId: options.channelId }),
        ...(options?.publishedAfter !== undefined && {
          publishedAfter: options.publishedAfter.toISOString(),
        }),
        ...(options?.publishedBefore !== undefined && {
          publishedBefore: options.publishedBefore.toISOString(),
        }),
      });

      if (!response.data)
        throw ProviderError.externalService("youtube", "Search failed - no response data");

      return (response.data.items || []).map((item: youtube_v3.Schema$SearchResult) => ({
        videoId: item.id?.videoId || "",
        title: item.snippet?.title || "",
        description: item.snippet?.description || "",
        publishedAt: item.snippet?.publishedAt || "",
        channelId: item.snippet?.channelId || "",
        channelTitle: item.snippet?.channelTitle || "",
        ...(item.snippet?.thumbnails?.high?.url && {
          thumbnailUrl: item.snippet.thumbnails.high.url,
        }),
      }));
    };

    return circuitBreaker.call("youtube-api", "search-videos", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...METADATA_CB_OPTIONS,
      // Public-resource read: fold credential AND the query + options so distinct
      // searches never collide (query X never returns query Y's cached results).
      cacheKeyDiscriminant: hashCallScope(this.credentials, query, options),
    });
  }

  /**
   * @method updateVideo
   * @description Reads the video's current snippet and status with videos.list, then updates it
   *   with videos.update. A field the caller leaves out or sends empty keeps its current value.
   *   The call is never cached and has no fallback.
   * @param videoId - The YouTube video ID
   * @param updates - New title, description, tags, category and privacy, each optional
   * @returns The updated video's identity and snippet fields; the promise rejects with a
   *   not-found provider error when the video, its snippet or its status is missing, or when
   *   the API returns no data or no video ID.
   */
  async updateVideo(
    videoId: string,
    updates: {
      title?: string;
      description?: string;
      tags?: string[];
      categoryId?: string;
      privacy?: "public" | "private" | "unlisted";
    }
  ): Promise<YouTubeUploadResponse> {
    const apiCall = async (): Promise<YouTubeUploadResponse> => {
      await this.refreshTokenIfNeeded();

      const currentVideo = await this.youtube.videos.list({
        part: ["snippet", "status"],
        id: [videoId],
      });
      if (!currentVideo.data.items || currentVideo.data.items.length === 0)
        throw ProviderError.notFound("youtube", "Video");

      const current = currentVideo.data.items[0];
      if (!current) throw ProviderError.notFound("youtube", "Video data");
      if (!current.snippet || !current.status)
        throw ProviderError.notFound("youtube", "Video snippet or status");

      const response = await this.youtube.videos.update({
        part: ["snippet", "status"],
        requestBody: {
          id: videoId,
          snippet: {
            // `||`, NOT `??`, and the difference is behaviour, not style. A
            // caller that sends an empty string or an empty array means "I am
            // not setting this", and `||` falls through to the current value —
            // which is what this code did before and what the YouTube API
            // requires, since it rejects an empty required field with a 400.
            // `?? null` only tails the chain, because googleapis types these as
            // `T | null` and `exactOptionalPropertyTypes` refuses `undefined`.
            title: updates.title || current.snippet.title || null,
            description: updates.description || current.snippet.description || null,
            tags: updates.tags || current.snippet.tags || null,
            categoryId: updates.categoryId || current.snippet.categoryId || null,
            channelId: this.credentials.channelId,
          },
          status: {
            privacyStatus: updates.privacy || current.status.privacyStatus || null,
            selfDeclaredMadeForKids: current.status.selfDeclaredMadeForKids ?? null,
          },
        },
      });

      if (!response.data)
        throw ProviderError.externalService("youtube", "Video update failed - no response data");
      if (!response.data.id)
        throw ProviderError.externalService("youtube", "Video update failed - no video ID");

      const snippet = response.data.snippet;
      return {
        id: response.data.id,
        title: snippet?.title || updates.title || "",
        description: snippet?.description || updates.description || "",
        publishedAt: snippet?.publishedAt || "",
        channelId: snippet?.channelId || this.credentials.channelId,
        ...(snippet?.thumbnails?.default?.url && { thumbnailUrl: snippet.thumbnails.default.url }),
      };
    };

    return circuitBreaker.call("youtube-api", "update-video", apiCall, [], {
      timeout: 30000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE + closure partition by credential + the
      // target video so updating video B never runs video A's bound closure (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials, videoId),
    });
  }

  /**
   * @method uploadThumbnail
   * @description Downloads the image at `thumbnailUrl` and sets it as the video's thumbnail
   *   with thumbnails.set. The call is never cached and has no fallback.
   * @param videoId - The YouTube video ID
   * @param thumbnailUrl - URL of the image to download
   * @returns `true` once the thumbnail is set; the promise rejects when the download or the
   *   API call fails.
   */
  async uploadThumbnail(videoId: string, thumbnailUrl: string): Promise<boolean> {
    const apiCall = async (): Promise<boolean> => {
      await this.refreshTokenIfNeeded();

      const thumbnailResponse = await fetch(thumbnailUrl);
      if (!thumbnailResponse.ok)
        throw ProviderError.externalService(
          "youtube",
          `Failed to fetch thumbnail: ${thumbnailResponse.status}`
        );

      const thumbnailBuffer = await thumbnailResponse.arrayBuffer();
      const thumbnailStream = Readable.from(Buffer.from(thumbnailBuffer));

      await this.youtube.thumbnails.set({ videoId, media: { body: thumbnailStream } });
      return true;
    };

    return circuitBreaker.call("youtube-api", "upload-thumbnail", apiCall, [], {
      timeout: 60000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE + closure partition by credential + the
      // target video so uploading a thumbnail for video B never runs video A's
      // bound closure (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials, videoId),
    });
  }

  /**
   * @method getChannelStats
   * @description Reads the configured channel's counters, custom URL, country and uploads
   *   playlist with channels.list (snippet, statistics and content details). The response is
   *   cached per credential.
   * @returns Subscriber, video and view counts, the uploads playlist ID ("" when absent) and the
   *   custom URL and country when present; the promise rejects with a not-found provider error
   *   when the channel or one of its parts is missing, or with the last error when the call and
   *   every fallback fail.
   */
  async getChannelStats(): Promise<{
    subscriberCount: number;
    videoCount: number;
    viewCount: number;
    customUrl?: string;
    country?: string;
    uploads: string;
  }> {
    const apiCall = async () => {
      await this.refreshTokenIfNeeded();

      const response = await this.youtube.channels.list({
        part: ["snippet", "statistics", "contentDetails"],
        id: [this.credentials.channelId],
      });

      if (!response.data.items || response.data.items.length === 0)
        throw ProviderError.notFound("youtube", "Channel");
      const channel = response.data.items[0];
      if (!channel) throw ProviderError.notFound("youtube", "Channel data");
      if (!channel.statistics || !channel.snippet || !channel.contentDetails) {
        throw ProviderError.notFound("youtube", "Channel statistics, snippet, or content details");
      }

      return {
        subscriberCount: parseInt(channel.statistics.subscriberCount || "0"),
        videoCount: parseInt(channel.statistics.videoCount || "0"),
        viewCount: parseInt(channel.statistics.viewCount || "0"),
        ...(channel.snippet.customUrl && { customUrl: channel.snippet.customUrl }),
        ...(channel.snippet.country && { country: channel.snippet.country }),
        uploads: channel.contentDetails.relatedPlaylists?.uploads || "",
      };
    };

    return circuitBreaker.call("youtube-api", "get-channel-stats", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...METADATA_CB_OPTIONS,
      // PII (channel stats): scope by the credential so channel B never receives
      // channel A's cached stats or shares A's breaker instance.
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method getVideoComments
   * @description Fetches comment threads for a video via commentThreads.list.
   *              Uses 1 quota unit per call.
   * @param videoId - The YouTube video ID
   * @param maxResults - Max results per page (default 20, max 100)
   * @param pageToken - Pagination token from a previous response
   * @returns The comment threads of the page, newest first, and the next page token when the
   *   API gives one; the promise rejects with the last error when the call and every fallback
   *   fail.
   */
  async getVideoComments(
    videoId: string,
    maxResults: number = 20,
    pageToken?: string
  ): Promise<{
    items: Array<{
      id: string;
      snippet: {
        topLevelComment: {
          id: string;
          snippet: {
            textDisplay: string;
            authorDisplayName: string;
            authorChannelId?: { value: string };
            authorProfileImageUrl?: string;
            publishedAt: string;
          };
        };
        totalReplyCount: number;
      };
    }>;
    nextPageToken?: string;
  }> {
    const apiCall = async () => {
      await this.refreshTokenIfNeeded();

      const response = await this.youtube.commentThreads.list({
        part: ["snippet"],
        videoId,
        maxResults: Math.min(maxResults, 100),
        order: "time",
        ...(pageToken ? { pageToken } : {}),
      });

      return {
        items: (response.data.items || []).map((item) => ({
          id: item.id || "",
          snippet: {
            topLevelComment: {
              id: item.snippet?.topLevelComment?.id || "",
              snippet: {
                textDisplay: item.snippet?.topLevelComment?.snippet?.textDisplay || "",
                authorDisplayName: item.snippet?.topLevelComment?.snippet?.authorDisplayName || "",
                ...(item.snippet?.topLevelComment?.snippet?.authorChannelId
                  ? {
                      authorChannelId: item.snippet.topLevelComment.snippet.authorChannelId as {
                        value: string;
                      },
                    }
                  : {}),
                ...(item.snippet?.topLevelComment?.snippet?.authorProfileImageUrl
                  ? {
                      authorProfileImageUrl:
                        item.snippet.topLevelComment.snippet.authorProfileImageUrl,
                    }
                  : {}),
                publishedAt: item.snippet?.topLevelComment?.snippet?.publishedAt || "",
              },
            },
            totalReplyCount: item.snippet?.totalReplyCount || 0,
          },
        })),
        ...(response.data.nextPageToken ? { nextPageToken: response.data.nextPageToken } : {}),
      };
    };

    return circuitBreaker.call("youtube-api", "get-video-comments", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...METADATA_CB_OPTIONS,
      // Public-resource-by-id read: fold credential AND videoId + pagination so
      // video X never returns video Y's cached comments and pages never collide.
      cacheKeyDiscriminant: hashCallScope(this.credentials, videoId, maxResults, pageToken),
    });
  }

  /**
   * @method postComment
   * @description Posts a comment on a video or replies to an existing comment.
   *              Uses 50 quota units per call.
   * @param videoId - The YouTube video ID
   * @param text - Comment text
   * @param parentId - Optional parent comment ID for threaded replies
   * @returns The new comment's ID and publication time; the promise rejects when the token
   *   refresh or the API call fails. The call is never cached and has no fallback.
   */
  async postComment(
    videoId: string,
    text: string,
    parentId?: string
  ): Promise<{ id: string; publishedAt: string }> {
    const apiCall = async () => {
      await this.refreshTokenIfNeeded();

      if (parentId) {
        // Reply to existing comment
        const response = await this.youtube.comments.insert({
          part: ["snippet"],
          requestBody: {
            snippet: {
              parentId,
              textOriginal: text,
            },
          },
        });

        return {
          id: response.data.id || "",
          publishedAt: response.data.snippet?.publishedAt || new Date().toISOString(),
        };
      }

      // New top-level comment
      const response = await this.youtube.commentThreads.insert({
        part: ["snippet"],
        requestBody: {
          snippet: {
            videoId,
            topLevelComment: {
              snippet: {
                textOriginal: text,
              },
            },
          },
        },
      });

      return {
        id: response.data.id || "",
        publishedAt:
          response.data.snippet?.topLevelComment?.snippet?.publishedAt || new Date().toISOString(),
      };
    };

    return circuitBreaker.call("youtube-api", "post-comment", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 2,
      baseDelay: 2000,
      maxDelay: 15000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE + closure partition by credential + the
      // target video/parent so commenting on video B never runs video A's bound
      // closure (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.credentials, videoId, parentId),
    });
  }

  /**
   * @method forceCircuitBreakerOpen
   * @description Forces the circuit breaker open for an operation of `youtube-api`.
   * @param operation - Operation name the breaker is registered under
   * @returns `true` when at least one breaker matched and was opened, `false` otherwise.
   */
  forceCircuitBreakerOpen(operation: string): boolean {
    return circuitBreaker.forceOpen("youtube-api", operation);
  }

  /**
   * @method forceCircuitBreakerClose
   * @description Forces the circuit breaker closed for an operation of `youtube-api`.
   * @param operation - Operation name the breaker is registered under
   * @returns `true` when at least one breaker matched and was closed, `false` otherwise.
   */
  forceCircuitBreakerClose(operation: string): boolean {
    return circuitBreaker.forceClose("youtube-api", operation);
  }

  private async refreshTokenIfNeeded(): Promise<void> {
    try {
      const { credentials } = await this.oauth2Client.refreshAccessToken();
      if (credentials.access_token) {
        this.oauth2Client.setCredentials(credentials);
        this.credentials.accessToken = credentials.access_token;
      }
    } catch (error) {
      throw ProviderError.unauthorized("youtube", `Failed to refresh YouTube token: ${error}`);
    }
  }
}
