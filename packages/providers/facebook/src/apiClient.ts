/**
 * @file apiClient.ts
 * @description Facebook Graph API client with circuit-breaker resilience,
 * rate limiting, token management, and media upload support.
 * Type definitions live in apiClientTypes.ts.
 * @layer infrastructure
 */

/// <reference path="./facebook-sdk.d.ts" />
import {
  createExternalApiCircuitBreaker,
  hashCallScope,
  ANALYTICS_CB_OPTIONS,
} from "@adapters/external-apis";
import { AppError } from "@shared/types";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:facebook:api-client");
import client from "prom-client";

// Re-export all types so existing importers continue to work
export type {
  FacebookCredentials,
  FacebookError,
  FacebookRateLimitInfo,
  FacebookBusinessAccount,
  FacebookPagePostResponse,
  FacebookMediaUploadResponse,
  FacebookPageInsightsResponse,
  FacebookPageResponse,
} from "./apiClientTypes.js";

import type {
  FacebookCredentials,
  FacebookError,
  FacebookRateLimitInfo,
  FacebookBusinessAccount,
  FacebookPagePostResponse,
  FacebookMediaUploadResponse,
  FacebookPageInsightsResponse,
  FacebookPageResponse,
} from "./apiClientTypes.js";

// Global registry for circuit breaker metrics
const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);

export class FacebookApiClient {
  readonly credentials: FacebookCredentials;
  private baseUrl = "https://graph.facebook.com/v23.0";
  private rateLimitInfo: FacebookRateLimitInfo | null = null;
  private lastRequestTime = 0;
  private requestCount = 0;
  private readonly maxRequestsPerHour = 200;

  constructor(credentials: FacebookCredentials) {
    this.credentials = credentials;
  }

  private updateRateLimitInfo(headers: Headers): void {
    const usage = headers.get("x-app-usage");
    if (usage) {
      try {
        const usageData = JSON.parse(usage);
        this.rateLimitInfo = {
          callCount: usageData.call_count || 0,
          totalTime: usageData.total_time || 0,
          totalCpuTime: usageData.total_cputime || 0,
          type: "application",
        };
      } catch (error) {
        logger.warn({ err: error }, "Failed to parse rate limit headers");
      }
    }
  }

  private async checkRateLimit(): Promise<void> {
    const now = Date.now();
    const timeSinceLastRequest = now - this.lastRequestTime;

    if (this.requestCount >= this.maxRequestsPerHour) {
      const resetTime = this.lastRequestTime + 60 * 60 * 1000;
      if (now < resetTime) {
        const waitTime = resetTime - now;
        logger.warn({ waitTimeMs: waitTime }, "Rate limit reached, waiting before next request");
        await new Promise((resolve) => setTimeout(resolve, waitTime));
        this.requestCount = 0;
      }
    }

    if (timeSinceLastRequest < 100) {
      await new Promise((resolve) => setTimeout(resolve, 100 - timeSinceLastRequest));
    }

    this.lastRequestTime = Date.now();
    this.requestCount++;
  }

  /**
   * @method makeApiRequest
   * @description Sends one Graph API request after the client-side rate limit allows it, records
   *   the app usage headers, and turns a Graph API error into the matching `AppError`.
   * @param endpoint - The Graph API path, starting with `/`, query string included
   * @param options - The fetch options merged into the request
   * @param usePageToken - Whether to add the page access token when the path carries none
   * @returns The successful response, its body not yet read
   */
  async makeApiRequest(
    endpoint: string,
    options: RequestInit = {},
    usePageToken = true
  ): Promise<Response> {
    await this.checkRateLimit();

    const url = new URL(`${this.baseUrl}${endpoint}`);
    if (usePageToken && !url.searchParams.has("access_token")) {
      url.searchParams.set("access_token", this.credentials.accessToken);
    }

    const response = await fetch(url.toString(), {
      ...options,
      headers: {
        "User-Agent": "SaaS-Prototype-Facebook-Client/1.0",
        ...options.headers,
      },
    });

    this.updateRateLimitInfo(response.headers);

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({
        error: {
          message: `HTTP ${response.status}: ${response.statusText}`,
          type: "OAuthException",
          code: response.status,
        },
      }));

      const fbError: FacebookError = errorData.error || errorData;

      if (fbError.code === 190 || fbError.code === 102) {
        throw AppError.unauthorized(
          `Facebook Auth Error: ${fbError.message} (Code: ${fbError.code})`
        );
      }
      if (fbError.code === 4 || fbError.code === 17 || fbError.code === 341) {
        throw AppError.tooManyRequests(
          `Facebook Rate Limit Error: ${fbError.message} (Code: ${fbError.code})`
        );
      }
      if (fbError.code === 100) {
        throw AppError.badRequest(
          `Facebook Invalid Parameter Error: ${fbError.message} (Code: ${fbError.code})`
        );
      }

      throw AppError.externalService(
        "facebook",
        `Facebook API Error: ${fbError.message} (Code: ${fbError.code}, Type: ${fbError.type})`
      );
    }

    return response;
  }

  /**
   * @method getRateLimitStatus
   * @description Reads the app usage reported by the last Graph API response.
   * @returns The last rate-limit usage, or null before any response carried it
   */
  getRateLimitStatus(): FacebookRateLimitInfo | null {
    return this.rateLimitInfo;
  }

  /**
   * @method getBusinessAccount
   * @description Fetches the verification, timezone and currency fields of the configured page.
   * @returns The business fields of the page
   */
  async getBusinessAccount(): Promise<FacebookBusinessAccount> {
    const response = await this.makeApiRequest(
      `/${this.credentials.pageId}?fields=id,name,verification_status,timezone_id,currency`
    );
    return response.json();
  }

  /**
   * @method validateLongLivedToken
   * @description Inspects the configured access token through the debug_token endpoint; a failed
   *   inspection counts as an invalid token.
   * @returns Whether the token is valid, with its expiry, scopes and app id when Facebook reports them
   */
  async validateLongLivedToken(): Promise<{
    isValid: boolean;
    expiresAt?: Date;
    scopes?: string[];
    appId?: string;
  }> {
    try {
      const response = await this.makeApiRequest(
        `/debug_token?input_token=${this.credentials.accessToken}`,
        {},
        false
      );
      const data = await response.json();
      const tokenInfo = data.data;
      return {
        isValid: tokenInfo.is_valid || false,
        ...(tokenInfo.expires_at ? { expiresAt: new Date(tokenInfo.expires_at * 1000) } : {}),
        ...(tokenInfo.scopes ? { scopes: tokenInfo.scopes } : {}),
        ...(tokenInfo.app_id ? { appId: tokenInfo.app_id } : {}),
      };
    } catch (error) {
      logger.warn({ err: error }, "Token validation failed");
      return { isValid: false };
    }
  }

  /**
   * @method exchangeForLongLivedToken
   * @description Exchanges a short-lived user token for a long-lived one with the app credentials.
   * @param shortLivedToken - The short-lived token to exchange
   * @returns The long-lived token, its type and its lifetime in seconds when given
   */
  async exchangeForLongLivedToken(shortLivedToken: string): Promise<{
    accessToken: string;
    tokenType: string;
    expiresIn?: number;
  }> {
    const url = new URL(`${this.baseUrl}/oauth/access_token`);
    url.searchParams.set("grant_type", "fb_exchange_token");
    url.searchParams.set("client_id", this.credentials.appId);
    url.searchParams.set("client_secret", this.credentials.appSecret);
    url.searchParams.set("fb_exchange_token", shortLivedToken);

    const response = await fetch(url.toString());
    if (!response.ok)
      throw AppError.externalService(
        "facebook",
        `Failed to exchange token: ${response.statusText}`
      );
    return response.json();
  }

  /**
   * @method getAppAccessToken
   * @description Obtains an app access token through the client-credentials grant.
   * @returns The app access token
   */
  async getAppAccessToken(): Promise<string> {
    const url = new URL(`${this.baseUrl}/oauth/access_token`);
    url.searchParams.set("client_id", this.credentials.appId);
    url.searchParams.set("client_secret", this.credentials.appSecret);
    url.searchParams.set("grant_type", "client_credentials");

    const response = await fetch(url.toString());
    if (!response.ok)
      throw AppError.externalService(
        "facebook",
        `Failed to get app access token: ${response.statusText}`
      );
    const data = await response.json();
    return data.access_token;
  }

  /**
   * @method validateCredentials
   * @description Confirms that the configured page is reachable and its access token is valid,
   *   through the circuit breaker and with no response cache.
   * @returns The page id, name, username and page access token
   */
  async validateCredentials(): Promise<FacebookPageResponse> {
    const apiCall = async (): Promise<FacebookPageResponse> => {
      const response = await this.makeApiRequest(
        `/${this.credentials.pageId}?fields=id,name,username,access_token`
      );
      const data = await response.json();

      const tokenValidation = await this.validateLongLivedToken();
      if (!tokenValidation.isValid)
        throw AppError.unauthorized("Access token is invalid or expired");

      return {
        id: data.id,
        name: data.name,
        username: data.username,
        access_token: data.access_token,
      };
    };

    // Defense-in-depth (N-SEC-1): the response embeds the Page `access_token`, a
    // secret. Caching it in process memory risks cross-tenant disclosure, so this
    // op is NOT cached at all. The discriminant still scopes circuit STATE per
    // credential so one account's auth failures never open another's circuit.
    return circuitBreaker.call("facebook-api", "validate-credentials", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method uploadMedia
   * @description Downloads the media at a URL and uploads it to the page's photos or videos,
   *   through the circuit breaker.
   * @param mediaUrl - The URL the media is downloaded from
   * @param mediaType - Whether the media is a photo or a video
   * @param options - The publication flag, caption, spherical-photo flag and scheduled time
   * @returns The uploaded media id, its media key, its size in bytes and its post id when published
   */
  async uploadMedia(
    mediaUrl: string,
    mediaType: "photo" | "video" = "photo",
    options: {
      published?: boolean;
      caption?: string;
      allowSpherePhoto?: boolean;
      scheduledPublishTime?: number;
    } = {}
  ): Promise<FacebookMediaUploadResponse> {
    const apiCall = async (): Promise<FacebookMediaUploadResponse> => {
      const mediaResponse = await fetch(mediaUrl);
      if (!mediaResponse.ok) {
        throw AppError.externalService(
          "facebook",
          `Failed to fetch media: ${mediaResponse.status} ${mediaResponse.statusText}`
        );
      }

      const mediaBuffer = await mediaResponse.arrayBuffer();
      const contentType = mediaResponse.headers.get("content-type") || "image/jpeg";
      const endpoint = mediaType === "video" ? "videos" : "photos";

      const formData = new FormData();
      formData.append("source", new Blob([mediaBuffer], { type: contentType }));
      formData.append("access_token", this.credentials.accessToken);

      if (options.published !== undefined)
        formData.append("published", options.published.toString());
      if (options.caption) formData.append("caption", options.caption);
      if (options.allowSpherePhoto !== undefined)
        formData.append("allow_spherical_photo", options.allowSpherePhoto.toString());
      if (options.scheduledPublishTime)
        formData.append("scheduled_publish_time", options.scheduledPublishTime.toString());

      const response = await fetch(`${this.baseUrl}/${this.credentials.pageId}/${endpoint}`, {
        method: "POST",
        body: formData,
      });

      this.updateRateLimitInfo(response.headers);

      if (!response.ok) {
        const errorData = await response
          .json()
          .catch(() => ({ error: { message: "Unknown error" } }));
        throw AppError.externalService(
          "facebook",
          `Facebook media upload error: ${response.status} - ${errorData.error?.message || response.statusText}`
        );
      }

      const data = await response.json();
      return {
        id: data.id,
        media_key: `facebook_${data.id}`,
        size: mediaBuffer.byteLength,
        post_id: data.post_id,
      };
    };

    return circuitBreaker.call("facebook-api", "upload-media", apiCall, [], {
      timeout: mediaType === "video" ? 300000 : 60000,
      errorThresholdPercentage: 70,
      resetTimeout: 90000,
      maxRetries: 2,
      baseDelay: 3000,
      maxDelay: 15000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op: uncached; STATE partitions per credential (W-1).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method uploadUnpublishedMedia
   * @description Uploads a media without publishing it, so a later post can attach it.
   * @param mediaUrl - The URL the media is downloaded from
   * @param mediaType - Whether the media is a photo or a video
   * @returns The uploaded media id and its media key
   */
  async uploadUnpublishedMedia(
    mediaUrl: string,
    mediaType: "photo" | "video" = "photo"
  ): Promise<{ id: string; media_key: string }> {
    const result = await this.uploadMedia(mediaUrl, mediaType, { published: false });
    return { id: result.id, media_key: result.media_key };
  }

  /**
   * @method batchUploadMedia
   * @description Uploads several media unpublished, one after the other; the first failure stops
   *   the batch and is rethrown.
   * @param mediaUrls - The media to upload, each with its URL and type
   * @returns The uploaded media ids and keys, each with its source URL
   */
  async batchUploadMedia(
    mediaUrls: Array<{ url: string; type: "photo" | "video"; caption?: string }>
  ): Promise<Array<{ id: string; media_key: string; url: string }>> {
    const results = [];
    for (const media of mediaUrls) {
      try {
        const result = await this.uploadUnpublishedMedia(media.url, media.type);
        results.push({ ...result, url: media.url });
        await new Promise((resolve) => setTimeout(resolve, 1000));
      } catch (error) {
        logger.error({ err: error, url: media.url }, "Failed to upload media");
        throw error;
      }
    }
    return results;
  }

  /**
   * @method postToPage
   * @description Publishes a post to the page feed with the given uploaded media attached, through
   *   the circuit breaker, then reads back its details.
   * @param message - The post text
   * @param mediaIds - The ids of unpublished media to attach
   * @returns The post id, with its creation time, message and permalink when Facebook returns them
   */
  async postToPage(message: string, mediaIds: string[] = []): Promise<FacebookPagePostResponse> {
    const apiCall = async (): Promise<FacebookPagePostResponse> => {
      const postData: Record<string, string> = {
        message,
        access_token: this.credentials.accessToken,
      };
      if (mediaIds.length > 0) {
        postData.attached_media = JSON.stringify(mediaIds.map((id) => ({ media_fbid: id })));
      }

      const response = await fetch(
        `https://graph.facebook.com/v23.0/${this.credentials.pageId}/feed`,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams(postData),
        }
      );

      if (!response.ok) {
        const errorData = await response
          .json()
          .catch(() => ({ error: { message: "Unknown error" } }));
        throw AppError.externalService(
          "facebook",
          `Facebook post error: ${response.status} - ${errorData.error?.message || response.statusText}`
        );
      }

      const data = await response.json();
      const postDetailsResponse = await fetch(
        `https://graph.facebook.com/v23.0/${data.id}?fields=id,created_time,message,permalink_url&access_token=${this.credentials.accessToken}`,
        { method: "GET" }
      );

      let postDetails: Record<string, string | undefined> = { id: data.id };
      if (postDetailsResponse.ok) postDetails = await postDetailsResponse.json();

      return {
        id: postDetails.id || data.id || "",
        ...(postDetails.created_time && { created_time: postDetails.created_time }),
        ...(postDetails.message && { message: postDetails.message }),
        ...(postDetails.permalink_url && { permalink_url: postDetails.permalink_url }),
      };
    };

    return circuitBreaker.call("facebook-api", "post-to-page", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      // Write op: uncached; STATE partitions per credential (W-1).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method getPageInsights
   * @description Fetches the page's impressions, engaged users, fans and post engagements through
   *   the circuit breaker, cached per credential and time window, with a fallback that reports
   *   zero for every metric.
   * @param since - The start of the window, used only together with until
   * @param until - The end of the window, used only together with since
   * @returns The latest value of each metric
   */
  async getPageInsights(since?: Date, until?: Date): Promise<FacebookPageInsightsResponse> {
    const apiCall = async (): Promise<FacebookPageInsightsResponse> => {
      const params = new URLSearchParams({
        metric: "page_impressions,page_engaged_users,page_fans,page_post_engagements",
        access_token: this.credentials.accessToken,
      });
      if (since && until) {
        params.append("since", Math.floor(since.getTime() / 1000).toString());
        params.append("until", Math.floor(until.getTime() / 1000).toString());
      }

      const response = await fetch(
        `https://graph.facebook.com/v23.0/${this.credentials.pageId}/insights?${params}`,
        { method: "GET", headers: { "Content-Type": "application/json" } }
      );

      if (!response.ok) {
        const errorData = await response
          .json()
          .catch(() => ({ error: { message: "Unknown error" } }));
        throw AppError.externalService(
          "facebook",
          `Facebook insights error: ${response.status} - ${errorData.error?.message || response.statusText}`
        );
      }

      const data = await response.json();
      const insights: FacebookPageInsightsResponse = {
        impressions: 0,
        engagements: 0,
        likes: 0,
        shares: 0,
        comments: 0,
        clicks: 0,
      };

      if (data.data && Array.isArray(data.data)) {
        for (const metric of data.data) {
          const values = metric.values || [];
          const latestValue = values.length > 0 ? values[values.length - 1] : null;
          if (latestValue && latestValue.value !== undefined) {
            switch (metric.name) {
              case "page_impressions":
                insights.impressions = latestValue.value;
                break;
              case "page_engaged_users":
                insights.engagements = latestValue.value;
                break;
              case "page_fans":
                insights.likes = latestValue.value;
                break;
              case "page_post_engagements":
                insights.shares = latestValue.value;
                break;
            }
          }
        }
      }
      return insights;
    };

    const fallbackResponse: FacebookPageInsightsResponse = {
      impressions: 0,
      engagements: 0,
      likes: 0,
      shares: 0,
      comments: 0,
      clicks: 0,
    };
    const fallback = async (): Promise<FacebookPageInsightsResponse> => {
      logger.warn("Using fallback response for Facebook Analytics");
      return fallbackResponse;
    };

    return circuitBreaker.call("facebook-api", "get-page-insights", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...ANALYTICS_CB_OPTIONS,
      // PII page analytics: fold the credential AND the time window so distinct
      // since/until ranges never share a cached insights payload.
      cacheKeyDiscriminant: hashCallScope(this.credentials, since?.getTime(), until?.getTime()),
      fallback,
    });
  }

  /**
   * @method getPostComments
   * @description Fetches comments on a post via GET /{post-id}/comments.
   *              Supports cursor-based pagination and 2-level threading.
   * @param postId - The Facebook post ID
   * @param limit - Max comments per page (default 25)
   * @param after - Cursor for pagination
   * @returns One page of comments, with the paging cursors
   */
  async getPostComments(
    postId: string,
    limit: number = 25,
    after?: string
  ): Promise<{
    data: Array<{
      id: string;
      message: string;
      from: { id: string; name: string };
      created_time: string;
      parent?: { id: string };
    }>;
    paging?: { cursors?: { after?: string }; next?: string };
  }> {
    let url =
      `/${postId}/comments?fields=id,message,from,created_time,parent` +
      `&limit=${Math.min(limit, 100)}` +
      `&order=reverse_chronological`;

    if (after) {
      url += `&after=${encodeURIComponent(after)}`;
    }

    const response = await this.makeApiRequest(url);
    return response.json();
  }

  /**
   * @method getMentionById
   * @description Fetches a single object (post or comment) the page was tagged in
   *              via GET /{object-id}. Used by the brand-listening webhook path to
   *              fetch the full mention object before persisting.
   * @param objectId - The Facebook post or comment ID from the mention webhook
   * @returns The mention's id, with its text, author, creation time and permalink when present
   */
  async getMentionById(objectId: string): Promise<{
    id: string;
    message?: string;
    story?: string;
    from?: { id: string; name: string };
    created_time?: string;
    permalink_url?: string;
  }> {
    const url = `/${objectId}?fields=id,message,story,from,created_time,permalink_url`;
    const response = await this.makeApiRequest(url);
    return response.json();
  }

  /**
   * @method replyToComment
   * @description Posts a reply to a comment via POST /{comment-id}/comments.
   * @param commentId - The comment ID to reply to
   * @param message - The reply text
   * @returns The id of the reply
   */
  async replyToComment(commentId: string, message: string): Promise<{ id: string }> {
    const response = await this.makeApiRequest(`/${commentId}/comments`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message,
        access_token: this.credentials.accessToken,
      }).toString(),
    });
    return response.json();
  }

  /**
   * @method postWithLink
   * @description Creates a post with an OG link preview on the page feed.
   * @param message - Post text
   * @param link - URL for OG preview
   * @returns The id of the post
   */
  async postWithLink(message: string, link: string): Promise<{ id: string }> {
    const response = await this.makeApiRequest(`/${this.credentials.pageId}/feed`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        message,
        link,
        access_token: this.credentials.accessToken,
      }).toString(),
    });
    return response.json();
  }

  /**
   * @method postScheduled
   * @description Creates a scheduled post on the page feed.
   *              Scheduled time must be between 10 minutes and 6 months from now.
   * @param message - Post text
   * @param scheduledPublishTime - Unix timestamp for when to publish
   * @param mediaIds - Optional array of unpublished media IDs to attach
   * @returns The id of the scheduled post
   */
  async postScheduled(
    message: string,
    scheduledPublishTime: number,
    mediaIds: string[] = []
  ): Promise<{ id: string }> {
    const postData: Record<string, string> = {
      message,
      published: "false",
      scheduled_publish_time: scheduledPublishTime.toString(),
      access_token: this.credentials.accessToken,
    };

    if (mediaIds.length > 0) {
      postData.attached_media = JSON.stringify(mediaIds.map((id) => ({ media_fbid: id })));
    }

    const response = await this.makeApiRequest(`/${this.credentials.pageId}/feed`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(postData).toString(),
    });
    return response.json();
  }

  /**
   * @method getCircuitBreakerStatus
   * @description Reads the state of every circuit of this client's breaker.
   * @returns The status of each circuit, by its key
   */
  getCircuitBreakerStatus(): Record<string, unknown> {
    return circuitBreaker.getAllStatuses();
  }

  /**
   * @method getMetricsRegistry
   * @description Gives the Prometheus registry that holds this client's circuit-breaker metrics.
   * @returns The metrics registry
   */
  static getMetricsRegistry(): client.Registry {
    return registry;
  }

  /**
   * @method clearCache
   * @description Drops every cached response of this client's circuit breaker.
   */
  clearCache(): void {
    circuitBreaker.clearCache("facebook-api");
  }

  /**
   * @method forceCircuitBreakerOpen
   * @description Opens every circuit of one Facebook operation, across all its partitions.
   * @param operation - The operation name, such as `post-to-page`
   * @returns Whether any circuit of that operation existed and was opened
   */
  forceCircuitBreakerOpen(operation: string): boolean {
    return circuitBreaker.forceOpen("facebook-api", operation);
  }

  /**
   * @method forceCircuitBreakerClose
   * @description Closes every circuit of one Facebook operation, across all its partitions.
   * @param operation - The operation name, such as `post-to-page`
   * @returns Whether any circuit of that operation existed and was closed
   */
  forceCircuitBreakerClose(operation: string): boolean {
    return circuitBreaker.forceClose("facebook-api", operation);
  }
}
