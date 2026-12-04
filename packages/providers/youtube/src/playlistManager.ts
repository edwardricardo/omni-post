/**
 * @file playlistManager.ts
 * @description YouTubePlaylistManager — adds a video to a playlist of a YouTube channel, through the
 * playlists circuit breaker. Types are defined in playlistTypes.ts.
 * @layer infrastructure
 */

import { youtube, youtube_v3 } from "@googleapis/youtube";
import { OAuth2Client } from "google-auth-library";
import { hashCallScope } from "@adapters/external-apis";
import { ProviderError } from "@providers/shared";
import { circuitBreaker, type PlaylistItem } from "./playlistTypes.js";

export class YouTubePlaylistManager {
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

    // The runtime "factory not available" throw that stood here guarded the cast
    // above it, not a real condition: it could only fire if the monolith's
    // dynamic namespace failed to carry `youtube`. The per-API import either
    // resolves at module load or the module does not load at all, so there is
    // nothing left for it to catch.
    this.youtube = youtube({
      version: "v3",
      auth: this.oauth2Client,
    });
  }

  /**
   * @method addVideoToPlaylist
   * @description Adds a video to a playlist. A write: the breaker never caches it.
   * @param playlistId - The playlist that receives the video.
   * @param videoId - The video to add.
   * @param position - The item's position in the playlist; the request carries none when it is
   *   absent.
   * @param note - A note sent on the item's snippet.
   * @param startAt - The second the item starts playing at.
   * @param endAt - The second the item stops playing at.
   * @returns The created playlist item.
   */
  async addVideoToPlaylist(
    playlistId: string,
    videoId: string,
    position?: number,
    note?: string,
    startAt?: number,
    endAt?: number
  ): Promise<PlaylistItem> {
    const apiCall = async (): Promise<PlaylistItem> => {
      await this.refreshTokenIfNeeded();

      const requestBody: youtube_v3.Schema$PlaylistItem = {
        snippet: {
          playlistId,
          resourceId: {
            kind: "youtube#video",
            videoId,
          },
          ...(position !== undefined && { position }),
        },
      };

      // Add time-based parameters if specified
      if (startAt !== undefined || endAt !== undefined) {
        requestBody.contentDetails = {
          ...(startAt !== undefined && { startAt: this.formatTimeOffset(startAt) }),
          ...(endAt !== undefined && { endAt: this.formatTimeOffset(endAt) }),
        };
      }

      // Note: snippet.note is not part of the official API schema but used by some implementations
      if (note && requestBody.snippet) {
        (requestBody.snippet as Record<string, unknown>).note = note;
      }

      const response = await this.youtube.playlistItems.insert({
        part: ["snippet", "contentDetails"],
        requestBody,
      });

      if (!response.data.id) {
        throw ProviderError.externalService("youtube", "Failed to add video to playlist");
      }

      return this.mapPlaylistItemResponse(response.data);
    };

    return circuitBreaker.call("youtube-playlists", "add-video", apiCall, [], {
      timeout: 15000,
      errorThresholdPercentage: 60,
      resetTimeout: 60000,
      maxRetries: 3,
      baseDelay: 2000,
      maxDelay: 20000,
      jitterEnabled: true,
      cacheEnabled: false,
      fallbackEnabled: false,
      // Write op (stays uncached): STATE + closure partition by channel + the
      // playlist + video so adding to playlist B never runs playlist A's closure (W-1/D2b).
      cacheKeyDiscriminant: hashCallScope(this.refreshToken, this.channelId, playlistId, videoId),
    });
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private async refreshTokenIfNeeded(): Promise<void> {
    try {
      const { credentials } = await this.oauth2Client.refreshAccessToken();
      if (credentials.access_token) {
        this.oauth2Client.setCredentials(credentials);
      }
    } catch (error) {
      throw ProviderError.unauthorized(
        "youtube",
        `Failed to refresh YouTube Playlists token: ${error}`
      );
    }
  }

  private mapPlaylistItemResponse(item: youtube_v3.Schema$PlaylistItem): PlaylistItem {
    const snippet = item.snippet!;
    const resourceId = snippet.resourceId!;

    const result: PlaylistItem = {
      id: item.id!,
      videoId: resourceId.videoId!,
      title: snippet.title || "",
      description: snippet.description || "",
      channelTitle: snippet.channelTitle || "",
      publishedAt: snippet.publishedAt || "",
      position: snippet.position || 0,
      privacy: (item.status?.privacyStatus as "public" | "private" | "unlisted") || "public",
    };

    // Add optional properties only if they exist
    if (snippet.thumbnails?.high?.url) {
      result.thumbnailUrl = snippet.thumbnails.high.url;
    }
    if (item.contentDetails?.startAt) {
      result.startAt = this.parseTimeOffset(item.contentDetails.startAt);
    }
    if (item.contentDetails?.endAt) {
      result.endAt = this.parseTimeOffset(item.contentDetails.endAt);
    }

    return result;
  }

  private formatTimeOffset(seconds: number): string {
    // Convert seconds to YouTube time offset format (PT#M#S)
    const minutes = Math.floor(seconds / 60);
    const remainingSeconds = seconds % 60;
    return `PT${minutes}M${remainingSeconds}S`;
  }

  private parseTimeOffset(timeOffset: string): number {
    // Parse YouTube time offset format (PT#M#S) to seconds
    const match = timeOffset.match(/PT(?:(\d+)M)?(?:(\d+)S)?/);
    if (!match) return 0;

    const minutes = parseInt(match[1] || "0");
    const seconds = parseInt(match[2] || "0");

    return minutes * 60 + seconds;
  }
}
