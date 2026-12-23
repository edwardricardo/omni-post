/**
 * @file shorts.ts
 * @description YouTube Shorts service: uploads a Short via the YouTube Data API.
 * @layer infrastructure
 */

import { youtube, youtube_v3 } from "@googleapis/youtube";
import { OAuth2Client } from "google-auth-library";
import { Readable } from "stream";
import { hashCallScope } from "@adapters/external-apis";
import { ProviderError } from "@providers/shared";

// ─── Re-export types so existing consumers keep working ──────────────────────
export type { ShortsUploadRequest, ShortsResponse } from "./shortsTypes.js";

import { circuitBreaker, type ShortsUploadRequest, type ShortsResponse } from "./shortsTypes.js";

import {
  optimizeTitleForShorts,
  optimizeDescriptionForShorts,
  optimizeTagsForShorts,
  uploadCustomThumbnail,
} from "./shortsHelpers.js";

export class YouTubeShortsService {
  private oauth2Client: OAuth2Client;
  private youtube: youtube_v3.Youtube;
  private channelId: string;
  // Per-tenant OAuth refresh token — a SECRET that uniquely identifies this
  // tenant's grant (unlike channelId, which is PUBLIC and guessable). Folded as
  // the leading segment of every cacheKeyDiscriminant below so the breaker's L1
  // cache / STATE key is scoped by an unguessable per-tenant secret, not a public
  // id. clientId/clientSecret are the shared OAuth APP credentials, not per-tenant.
  private readonly refreshToken: string;

  constructor(credentials: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    accessToken?: string;
    channelId: string;
  }) {
    this.channelId = credentials.channelId;
    this.refreshToken = credentials.refreshToken;

    this.oauth2Client = new OAuth2Client(
      credentials.clientId,
      credentials.clientSecret,
      "urn:ietf:wg:oauth:2.0:oob"
    );

    this.oauth2Client.setCredentials({
      refresh_token: credentials.refreshToken,
      ...(credentials.accessToken && { access_token: credentials.accessToken }),
    });

    this.youtube = youtube({
      version: "v3",
      auth: this.oauth2Client,
    });
  }

  /**
   * @method uploadShort
   * @description Downloads the video from `request.videoUrl` and uploads it with videos.insert,
   *   its title, description and tags adjusted for Shorts, then sets the custom thumbnail when one
   *   is given. The call is never cached and has no fallback.
   * @param request - Video URL, title, description, privacy and optional tags, category and
   *   thumbnail
   * @returns The created Short, its duration always reported as 60 seconds; the promise rejects
   *   when the token refresh, the download or the upload fails, or when no video ID is returned.
   */
  async uploadShort(request: ShortsUploadRequest): Promise<ShortsResponse> {
    const apiCall = async (): Promise<ShortsResponse> => {
      await this.refreshTokenIfNeeded();

      // Fetch the video file
      const videoResponse = await fetch(request.videoUrl);
      if (!videoResponse.ok) {
        throw ProviderError.externalService(
          "youtube",
          `Failed to fetch video: ${videoResponse.status} ${videoResponse.statusText}`
        );
      }

      const videoBuffer = await videoResponse.arrayBuffer();
      const videoStream = Readable.from(Buffer.from(videoBuffer));

      const optimizedTitle = optimizeTitleForShorts(request.title);
      const optimizedDescription = optimizeDescriptionForShorts(request.description);
      const optimizedTags = optimizeTagsForShorts(request.tags || []);

      const requestBody = {
        snippet: {
          title: optimizedTitle,
          description: optimizedDescription,
          tags: optimizedTags,
          categoryId: request.categoryId || "24", // Entertainment category for Shorts
          defaultLanguage: "en",
        },
        status: {
          privacyStatus: request.privacy,
          selfDeclaredMadeForKids: false,
        },
      };

      const response = await this.youtube.videos.insert({
        part: ["snippet", "status", "statistics"],
        requestBody,
        media: {
          body: videoStream,
        },
      });

      if (!response.data.id) {
        throw ProviderError.externalService(
          "youtube",
          "Shorts upload failed - no video ID returned"
        );
      }

      if (request.thumbnailUrl) {
        await uploadCustomThumbnail(this.youtube, response.data.id, request.thumbnailUrl);
      }

      const snippet = response.data.snippet;
      const statistics = response.data.statistics;

      return {
        id: response.data.id,
        title: snippet?.title || request.title,
        description: snippet?.description || request.description,
        publishedAt: snippet?.publishedAt || new Date().toISOString(),
        channelId: snippet?.channelId || this.channelId,
        ...(snippet?.thumbnails?.high?.url && { thumbnailUrl: snippet.thumbnails.high.url }),
        duration: 60, // Shorts are max 60 seconds
        viewCount: parseInt(statistics?.viewCount || "0"),
        likeCount: parseInt(statistics?.likeCount || "0"),
        commentCount: parseInt(statistics?.commentCount || "0"),
        isShort: true,
      };
    };

    return circuitBreaker.call("youtube-shorts", "upload-short", apiCall, [], {
      timeout: 300000, // 5 minutes for video upload
      errorThresholdPercentage: 70,
      resetTimeout: 120000,
      maxRetries: 2,
      baseDelay: 5000,
      maxDelay: 30000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE + closure partition by channel + the
      // upload request so channel B never runs channel A's bound closure (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.refreshToken, this.channelId, request),
    });
  }

  private async refreshTokenIfNeeded(): Promise<void> {
    try {
      const { credentials } = await this.oauth2Client.refreshAccessToken();
      if (credentials.access_token) {
        this.oauth2Client.setCredentials(credentials);
      }
    } catch (error) {
      throw ProviderError.unauthorized(
        "youtube",
        `Failed to refresh YouTube Shorts token: ${error}`
      );
    }
  }
}
