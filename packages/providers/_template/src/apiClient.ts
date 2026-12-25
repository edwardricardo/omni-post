/**
 * @file apiClient.ts
 * @description Template API client skeleton showing the circuit-breaker + metrics pattern used
 *              by every provider adapter's API client implementation.
 * @layer infrastructure
 */
import { createExternalApiCircuitBreaker, hashCallScope } from "@adapters/external-apis";
import { guardedFetch } from "@packages/egress";
import client from "prom-client";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:template:api-client");

// Define your provider's credential interface
export interface ProviderCredentials {
  apiKey: string;
  apiSecret?: string;
  accessToken?: string;
  // Add other required credentials
}

// Define your provider's response interfaces
export interface ProviderPostResponse {
  id: string;
  text: string;
  created_at?: string;
  // Add other response fields
}

export interface ProviderUploadResponse {
  media_id: string;
  url: string;
  // Add other upload response fields
}

export interface ProviderAnalyticsResponse {
  data: Array<{
    id: string;
    metrics: {
      views: number;
      likes: number;
      shares: number;
      comments: number;
      // Add other metrics
    };
  }>;
}

// Global registry for circuit breaker metrics
const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry);

export class ProviderApiClient {
  private credentials: ProviderCredentials;
  private baseUrl = "https://api.provider.com/v1"; // Replace with actual API URL

  constructor(credentials: ProviderCredentials) {
    this.credentials = credentials;
  }

  private getHeaders(includeContentType = true): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.credentials.apiKey}`, // Adjust auth method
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
      const response = await guardedFetch(url, {
        ...options,
        headers: {
          ...this.getHeaders(),
          ...options.headers,
        },
      });

      if (!response.ok) {
        const errorText = await response.text();
        const error = new Error(
          `Provider API Error: ${response.status} ${response.statusText} - ${errorText}`
        );
        (error as unknown as Record<string, unknown>).status = response.status;
        (error as unknown as Record<string, unknown>).statusText = response.statusText;
        throw error;
      }

      return response.json() as Promise<T>;
    };

    const fallback = fallbackResponse
      ? async (): Promise<T> => {
          logger.warn({ operation }, "Using fallback response for Provider API");
          return fallbackResponse;
        }
      : undefined;

    return circuitBreaker.call(
      "provider-api", // Use your provider's name instead
      operation,
      apiCall,
      [],
      {
        timeout: 15000, // Adjust timeout for your provider
        errorThresholdPercentage: 60, // Adjust based on provider reliability
        resetTimeout: 60000, // 1 minute reset
        maxRetries: 3,
        baseDelay: 2000, // 2 seconds base delay
        maxDelay: 30000, // 30 seconds max delay
        jitterEnabled: true,
        cacheEnabled: operation === "validate-credentials", // Cache credential validation
        cacheTtl: 300000, // 5 minutes cache for credentials
        // Always scope the cache + circuit STATE by credential + operation + URL
        // so a cached payload and the circuit are per-tenant. Copy this pattern in
        // every new provider's request wrapper: a discriminant-less breaker call
        // shares circuit STATE across tenants (an availability/noisy-neighbor
        // concern). Cross-tenant disclosure itself is closed structurally by the
        // breaker's generic dispatcher (D8).
        cacheKeyDiscriminant: hashCallScope(this.credentials, operation, url),
        ...(fallback !== undefined && { fallback }),
      }
    );
  }

  /**
   * @method validateCredentials
   * @description Validates the credentials by calling the provider's auth endpoint.
   * @returns Whether they are valid, and the account they belong to when the provider names it
   */
  async validateCredentials(): Promise<{ valid: boolean; user?: unknown }> {
    return this.makeRequest<{ valid: boolean; user?: unknown }>(
      "validate-credentials",
      `${this.baseUrl}/auth/me`, // Adjust endpoint
      { method: "GET" }
    );
  }

  /**
   * @method postContent
   * @description Posts content to the provider.
   * @param text - The post's text
   * @param mediaIds - The ids of the media already uploaded
   * @param options - Provider-specific fields merged into the request
   * @returns The created post
   */
  async postContent(
    text: string,
    mediaIds: string[] = [],
    options?: Record<string, unknown>
  ): Promise<ProviderPostResponse> {
    const postData: Record<string, unknown> = { text };

    if (mediaIds.length > 0) {
      postData.media_ids = mediaIds; // Adjust field name
    }

    // Add any provider-specific options
    if (options) {
      Object.assign(postData, options);
    }

    return this.makeRequest<ProviderPostResponse>(
      "post-content",
      `${this.baseUrl}/posts`, // Adjust endpoint
      {
        method: "POST",
        body: JSON.stringify(postData),
      }
    );
  }

  /**
   * @method uploadMedia
   * @description Downloads a media file and uploads it to the provider.
   * @param mediaUrl - The address the media is downloaded from
   * @returns The uploaded media; the promise rejects when the download or the upload fails
   */
  async uploadMedia(mediaUrl: string): Promise<ProviderUploadResponse> {
    // First, fetch the media from the URL
    const mediaResponse = await circuitBreaker.call(
      "media-fetch",
      "download",
      async () => {
        const response = await guardedFetch(mediaUrl);
        if (!response.ok) {
          throw new Error(`Failed to fetch media: ${response.status} ${response.statusText}`);
        }
        return response;
      },
      [],
      {
        timeout: 30000, // 30 seconds for media download
        maxRetries: 2,
        baseDelay: 1000,
        jitterEnabled: true,
        // Scope circuit STATE by credential + source URL (D8 closes disclosure).
        cacheKeyDiscriminant: hashCallScope(this.credentials, mediaUrl),
      }
    );

    const mediaBuffer = await mediaResponse.arrayBuffer();
    const mediaType = mediaResponse.headers.get("content-type") || "image/jpeg";

    // Upload to provider
    const formData = new FormData();
    formData.append("media", new Blob([mediaBuffer], { type: mediaType }));

    return this.makeRequest<ProviderUploadResponse>(
      "upload-media",
      `${this.baseUrl}/media/upload`, // Adjust endpoint
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.credentials.apiKey}`,
        },
        body: formData,
      }
    );
  }

  /**
   * @method getAnalytics
   * @description Reads the metrics of a set of posts.
   * @param postIds - The posts to read
   * @returns One entry per post, every metric at 0 when the breaker's fallback answers
   */
  async getAnalytics(postIds: string[]): Promise<ProviderAnalyticsResponse> {
    const params = new URLSearchParams({
      ids: postIds.join(","),
    });

    const fallbackResponse: ProviderAnalyticsResponse = {
      data: postIds.map((id) => ({
        id,
        metrics: {
          views: 0,
          likes: 0,
          shares: 0,
          comments: 0,
        },
      })),
    };

    return this.makeRequest<ProviderAnalyticsResponse>(
      "get-analytics",
      `${this.baseUrl}/analytics?${params.toString()}`, // Adjust endpoint
      { method: "GET" },
      fallbackResponse
    );
  }

  /**
   * @method deleteContent
   * @description Deletes a post.
   * @param postId - The post to delete
   * @returns Whether the provider deleted it
   */
  async deleteContent(postId: string): Promise<{ deleted: boolean }> {
    return this.makeRequest<{ deleted: boolean }>(
      "delete-content",
      `${this.baseUrl}/posts/${postId}`, // Adjust endpoint
      { method: "DELETE" }
    );
  }

  /**
   * @method getCircuitBreakerStatus
   * @description Reads the state of the circuit breakers of the provider's operations.
   * @returns The status of each breaker, by its key
   */
  getCircuitBreakerStatus(): Record<string, unknown> {
    return circuitBreaker.getAllStatuses();
  }

  /**
   * @method getMetricsRegistry
   * @description Gives the registry the breakers' metrics are recorded in.
   * @returns The registry
   */
  static getMetricsRegistry(): client.Registry {
    return registry;
  }

  /**
   * @method clearCache
   * @description Clears the cached answers of the provider's calls and of the media downloads.
   */
  clearCache(): void {
    circuitBreaker.clearCache("provider-api");
    circuitBreaker.clearCache("media-fetch");
  }

  /**
   * @method forceCircuitBreakerOpen
   * @description Opens the breaker of an operation, for a test or an emergency.
   * @param operation - The operation
   * @returns Whether the operation had a breaker to open
   */
  forceCircuitBreakerOpen(operation: string): boolean {
    return circuitBreaker.forceOpen("provider-api", operation);
  }

  /**
   * @method forceCircuitBreakerClose
   * @description Closes the breaker of an operation, for a test or an emergency.
   * @param operation - The operation
   * @returns Whether the operation had a breaker to close
   */
  forceCircuitBreakerClose(operation: string): boolean {
    return circuitBreaker.forceClose("provider-api", operation);
  }
}
