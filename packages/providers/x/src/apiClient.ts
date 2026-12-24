/**
 * @file apiClient.ts
 * @description X/Twitter API client wrapping twitter-api-v2 with circuit breaker protection,
 *              fallback strategies, and metric instrumentation for tweets and media uploads.
 * @layer infrastructure
 */
import {
  createExternalApiCircuitBreaker,
  ANALYTICS_CB_OPTIONS,
  METADATA_CB_OPTIONS,
  hashCallScope,
} from "@adapters/external-apis";
import { downloadMedia } from "@providers/shared";
import client from "prom-client";
import { TwitterApi, type SendTweetV2Params, type TweetV2, type UserV2 } from "twitter-api-v2";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:x:api-client");

export interface XCredentials {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessTokenSecret: string;
  bearerToken: string;
  [key: string]: string | undefined;
}

export interface XTweetResponse {
  data: {
    id: string;
    text: string;
    author_id?: string;
    created_at?: string;
  };
}

export interface XUploadResponse {
  media_id_string: string;
  media_id: number;
  size: number;
  media_key: string;
}

export interface XUserResponse {
  data: {
    id: string;
    name: string;
    username: string;
  };
}

export interface XAnalyticsResponse {
  data: Array<{
    id: string;
    public_metrics: {
      retweet_count: number;
      like_count: number;
      reply_count: number;
      quote_count: number;
    };
  }>;
}

export interface XSearchReplyResult {
  id: string;
  text: string;
  author_id?: string;
  created_at?: string;
  in_reply_to_user_id?: string;
  conversation_id?: string;
}

export interface XSearchRepliesResponse {
  data: XSearchReplyResult[];
  meta?: {
    next_token?: string;
    result_count: number;
  };
}

export interface XMentionResult {
  id: string;
  text: string;
  author_id?: string;
  author_name?: string;
  author_username?: string;
  author_avatar_url?: string;
  created_at?: string;
  lang?: string;
}

export interface XSearchMentionsResponse {
  data: XMentionResult[];
  meta?: {
    next_token?: string;
    result_count: number;
  };
}

export interface XPollOptions {
  options: string[];
  durationMinutes: number;
}

// Global registry for circuit breaker metrics
const registry = new client.Registry();
const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);

export class XApiClient {
  private credentials: XCredentials;
  private twitterApi: TwitterApi;

  constructor(credentials: XCredentials) {
    this.credentials = credentials;

    // Initialize Twitter API v2 client with OAuth 2.0 Bearer token
    this.twitterApi = new TwitterApi(credentials.bearerToken);
  }

  /**
   * @method validateCredentials
   * @description Validates credentials by calling the /2/users/me endpoint using
   *   twitter-api-v2. The response is cached for five minutes per credential.
   * @returns The authenticated user's id, name and username; the promise rejects with the
   *   last error when the call and every fallback fail.
   */
  async validateCredentials(): Promise<XUserResponse> {
    const apiCall = async (): Promise<XUserResponse> => {
      const user = await this.twitterApi.v2.me();
      return {
        data: {
          id: user.data.id,
          name: user.data.name,
          username: user.data.username,
        },
      };
    };

    return circuitBreaker.call("x-api", "validate-credentials", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      cacheTtl: 300000, // 5 minutes cache
      // PII read (own account profile): scope the cache + STATE per credential.
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method postTweet
   * @description Posts a single tweet using twitter-api-v2 library.
   *              Supports media attachments, replies, polls, and quote tweets.
   * @param text - The tweet text
   * @param mediaIds - Optional array of uploaded media IDs
   * @param replyToTweetId - Optional tweet ID to reply to
   * @param poll - Optional poll configuration (2-4 options, duration in minutes)
   * @param quoteTweetId - Optional tweet ID to quote
   * @returns The created tweet's id and text, with the author id and creation time when the API
   *   returns them; the promise rejects when the call fails. The call is never cached.
   */
  async postTweet(
    text: string,
    mediaIds: string[] = [],
    replyToTweetId?: string,
    poll?: XPollOptions,
    quoteTweetId?: string
  ): Promise<XTweetResponse> {
    const apiCall = async (): Promise<XTweetResponse> => {
      const tweetOptions: SendTweetV2Params = { text };

      if (mediaIds.length > 0) {
        tweetOptions.media = {
          media_ids: mediaIds as
            | [string]
            | [string, string]
            | [string, string, string]
            | [string, string, string, string],
        };
      }

      if (replyToTweetId) {
        tweetOptions.reply = { in_reply_to_tweet_id: replyToTweetId };
      }

      if (poll) {
        tweetOptions.poll = {
          options: poll.options,
          duration_minutes: poll.durationMinutes,
        };
      }

      if (quoteTweetId) {
        tweetOptions.quote_tweet_id = quoteTweetId;
      }

      const result = await this.twitterApi.v2.tweet(tweetOptions);
      const tweetData = result.data as TweetV2;

      return {
        data: {
          id: tweetData.id,
          text: tweetData.text,
          ...(tweetData.author_id ? { author_id: tweetData.author_id } : {}),
          ...(tweetData.created_at ? { created_at: tweetData.created_at } : {}),
        },
      };
    };

    return circuitBreaker.call("x-api", "post-tweet", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      // Write op: uncached, but STATE partitions per credential (W-1) so one
      // account's failures never open another's post-tweet circuit.
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method uploadMedia
   * @description Downloads the media at the given URL and uploads it through the v1 media
   *   upload of twitter-api-v2, using the response content type (image/jpeg when absent).
   *   The call is never cached and has no fallback.
   * @param mediaUrl - URL of the media file to download
   * @returns The media id as a string and a number, the byte size, and a `7_`-prefixed media
   *   key; the promise rejects when the download or the upload fails.
   */
  async uploadMedia(mediaUrl: string): Promise<XUploadResponse> {
    const apiCall = async (): Promise<XUploadResponse> => {
      // First, fetch the media from the URL
      const download = await downloadMedia(mediaUrl);
      if (!download.ok) {
        throw new Error(
          `Failed to fetch media: ${download.error.status} ${download.error.statusText}`
        );
      }

      const mediaBuffer = download.value.data;
      const mediaType = download.value.contentType || "image/jpeg";

      // Upload using twitter-api-v2 library (automatically handles v2 endpoints)
      const mediaId = await this.twitterApi.v1.uploadMedia(Buffer.from(mediaBuffer), {
        mimeType: mediaType,
      });

      return {
        media_id_string: mediaId,
        media_id: parseInt(mediaId, 10),
        size: mediaBuffer.byteLength,
        media_key: `7_${mediaId}`, // Standard format for v2
      };
    };

    return circuitBreaker.call("x-api", "upload-media", apiCall, [], {
      timeout: 60000, // 60 seconds for media upload
      errorThresholdPercentage: 70,
      resetTimeout: 90000,
      maxRetries: 2,
      baseDelay: 3000,
      maxDelay: 15000,
      jitterEnabled: true,
      cacheEnabled: false, // Don't cache media uploads
      fallbackEnabled: false, // Media uploads shouldn't fallback
      // Write op: uncached; STATE partitions per credential (W-1).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method getTweetAnalytics
   * @description Reads the public metrics (retweets, likes, replies and quotes) of the given
   *   tweets with a tweets lookup in twitter-api-v2. The response is cached per credential and
   *   tweet id set.
   * @param tweetIds - IDs of the tweets to look up
   * @returns One entry per returned tweet, with missing metrics as 0; when the breaker's
   *   fallback runs, one entry per requested id with every metric at 0.
   */
  async getTweetAnalytics(tweetIds: string[]): Promise<XAnalyticsResponse> {
    const apiCall = async (): Promise<XAnalyticsResponse> => {
      const tweets = await this.twitterApi.v2.tweets(tweetIds, {
        "tweet.fields": ["public_metrics", "created_at"],
      });

      return {
        data: tweets.data.map((tweet) => ({
          id: tweet.id,
          public_metrics: {
            retweet_count: tweet.public_metrics?.retweet_count || 0,
            like_count: tweet.public_metrics?.like_count || 0,
            reply_count: tweet.public_metrics?.reply_count || 0,
            quote_count: tweet.public_metrics?.quote_count || 0,
          },
        })),
      };
    };

    const fallbackResponse: XAnalyticsResponse = {
      data: tweetIds.map((id) => ({
        id,
        public_metrics: {
          retweet_count: 0,
          like_count: 0,
          reply_count: 0,
          quote_count: 0,
        },
      })),
    };

    const fallback = async (): Promise<XAnalyticsResponse> => {
      logger.warn("Using fallback response for X Analytics");
      return fallbackResponse;
    };

    return circuitBreaker.call("x-api", "get-analytics", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...ANALYTICS_CB_OPTIONS,
      // PII analytics scoped to specific tweet ids: fold the resource ids so
      // distinct id sets never collide, plus the credential for tenant scope.
      cacheKeyDiscriminant: hashCallScope(this.credentials, tweetIds),
      fallback,
    });
  }

  /**
   * @method deleteTweet
   * @description Deletes a tweet using twitter-api-v2. The call is never cached and has no
   *   fallback.
   * @param tweetId - The ID of the tweet to delete
   * @returns The `deleted` flag the API reports; the promise rejects when the call fails.
   */
  async deleteTweet(tweetId: string): Promise<{ data: { deleted: boolean } }> {
    const apiCall = async (): Promise<{ data: { deleted: boolean } }> => {
      const result = await this.twitterApi.v2.deleteTweet(tweetId);
      return {
        data: {
          deleted: result.data.deleted,
        },
      };
    };

    return circuitBreaker.call("x-api", "delete-tweet", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false, // Don't cache delete operations
      fallbackEnabled: false, // Delete operations shouldn't fallback
      // Write op: uncached; STATE partitions per credential (W-1).
      cacheKeyDiscriminant: hashCallScope(this.credentials),
    });
  }

  /**
   * @method searchReplies
   * @description Searches for replies to a tweet using conversation_id.
   *              Uses GET /2/tweets/search/recent with query `conversation_id:{tweetId}`.
   *              Requires Basic tier ($100/mo) or higher.
   * @param tweetId - The tweet ID to find replies for
   * @param maxResults - Maximum number of results (10-100, default 20)
   * @param nextToken - Pagination token from a previous response
   * @returns The matching tweets and, when the API returns it, the result count and next page
   *   token; the page size is clamped to 10-100. The promise rejects with the last error when
   *   the call and every fallback fail.
   */
  async searchReplies(
    tweetId: string,
    maxResults: number = 20,
    nextToken?: string
  ): Promise<XSearchRepliesResponse> {
    const apiCall = async (): Promise<XSearchRepliesResponse> => {
      const query = `conversation_id:${tweetId}`;
      const searchResult = await this.twitterApi.v2.search(query, {
        max_results: Math.min(Math.max(maxResults, 10), 100),
        "tweet.fields": ["author_id", "created_at", "in_reply_to_user_id", "conversation_id"],
        ...(nextToken ? { next_token: nextToken } : {}),
      });

      const tweets: XSearchReplyResult[] = (searchResult.data.data || []).map((tweet: TweetV2) => ({
        id: tweet.id,
        text: tweet.text,
        ...(tweet.author_id ? { author_id: tweet.author_id } : {}),
        ...(tweet.created_at ? { created_at: tweet.created_at } : {}),
        ...(tweet.in_reply_to_user_id ? { in_reply_to_user_id: tweet.in_reply_to_user_id } : {}),
        ...(tweet.conversation_id ? { conversation_id: tweet.conversation_id } : {}),
      }));

      return {
        data: tweets,
        ...(searchResult.data.meta
          ? {
              meta: {
                result_count: searchResult.data.meta.result_count,
                ...(searchResult.data.meta.next_token
                  ? { next_token: searchResult.data.meta.next_token }
                  : {}),
              },
            }
          : {}),
      };
    };

    return circuitBreaker.call("x-api", "search-replies", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...METADATA_CB_OPTIONS,
      // Replies to a specific tweet: fold the tweet id so distinct conversations
      // never share a cache entry (today's constant key corrupts them).
      cacheKeyDiscriminant: hashCallScope(this.credentials, tweetId),
    });
  }

  /**
   * @method searchMentions
   * @description Searches recent public tweets mentioning any of the given terms
   *              (market-wide brand listening). Uses GET /2/tweets/search/recent
   *              with an OR query and author expansions. Retweets are excluded to
   *              reduce duplication. Requires a paid tier with read access.
   * @param terms - Brand/competitor keywords or phrases (matched as an OR set)
   * @param maxResults - Maximum results per page (10-100, default 50)
   * @param startTime - ISO timestamp lower bound (maps to start_time)
   * @param nextToken - Pagination token from a previous response
   * @returns The matching tweets with their author name, username and avatar when the author
   *   expansion carries them, and, when the API returns it, the result count and next page
   *   token; the page size is clamped to 10-100. The promise rejects with the last error when
   *   the call and every fallback fail.
   */
  async searchMentions(
    terms: string[],
    maxResults: number = 50,
    startTime?: string,
    nextToken?: string
  ): Promise<XSearchMentionsResponse> {
    const apiCall = async (): Promise<XSearchMentionsResponse> => {
      const phrases = terms.map((t) => (t.includes(" ") ? `"${t}"` : t));
      const query = `(${phrases.join(" OR ")}) -is:retweet`;
      const searchResult = await this.twitterApi.v2.search(query, {
        max_results: Math.min(Math.max(maxResults, 10), 100),
        expansions: ["author_id"],
        "tweet.fields": ["author_id", "created_at", "lang"],
        "user.fields": ["username", "name", "profile_image_url"],
        ...(startTime ? { start_time: startTime } : {}),
        ...(nextToken ? { next_token: nextToken } : {}),
      });

      const users = new Map<string, UserV2>();
      for (const u of searchResult.data.includes?.users ?? []) {
        users.set(u.id, u);
      }

      const mentions: XMentionResult[] = (searchResult.data.data || []).map((tweet: TweetV2) => {
        const author = tweet.author_id ? users.get(tweet.author_id) : undefined;
        return {
          id: tweet.id,
          text: tweet.text,
          ...(tweet.author_id ? { author_id: tweet.author_id } : {}),
          ...(author?.name ? { author_name: author.name } : {}),
          ...(author?.username ? { author_username: author.username } : {}),
          ...(author?.profile_image_url ? { author_avatar_url: author.profile_image_url } : {}),
          ...(tweet.created_at ? { created_at: tweet.created_at } : {}),
          ...(tweet.lang ? { lang: tweet.lang } : {}),
        };
      });

      return {
        data: mentions,
        ...(searchResult.data.meta
          ? {
              meta: {
                result_count: searchResult.data.meta.result_count,
                ...(searchResult.data.meta.next_token
                  ? { next_token: searchResult.data.meta.next_token }
                  : {}),
              },
            }
          : {}),
      };
    };

    return circuitBreaker.call("x-api", "search-mentions", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: true,
      ...METADATA_CB_OPTIONS,
      // Market-wide search by terms: fold the query terms so distinct searches
      // never share a cache entry; credential kept for tenant scope.
      cacheKeyDiscriminant: hashCallScope(this.credentials, terms),
    });
  }

  /**
   * @method forceCircuitBreakerOpen
   * @description Forces the circuit breaker open for an operation of `x-api`.
   * @param operation - Operation name the breaker is registered under
   * @returns `true` when at least one breaker matched and was opened, `false` otherwise.
   */
  forceCircuitBreakerOpen(operation: string): boolean {
    return circuitBreaker.forceOpen("x-api", operation);
  }

  /**
   * @method forceCircuitBreakerClose
   * @description Forces the circuit breaker closed for an operation of `x-api`.
   * @param operation - Operation name the breaker is registered under
   * @returns `true` when at least one breaker matched and was closed, `false` otherwise.
   */
  forceCircuitBreakerClose(operation: string): boolean {
    return circuitBreaker.forceClose("x-api", operation);
  }
}
