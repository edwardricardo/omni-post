/**
 * @file stories.ts
 * @description Facebook Stories service — creates and manages 24-hour photo/video stories with
 *              links and stickers via the Graph API.
 * @layer infrastructure
 */
import { FacebookApiClient, FacebookCredentials } from "../apiClient.js";
import { createLogger } from "@observability/logger";

const logger = createLogger("provider:facebook:stories");

export interface FacebookStoryMedia {
  id: string;
  mediaType: "photo" | "video";
  url: string;
  thumbnailUrl?: string;
}

export interface FacebookStoryLink {
  url: string;
  displayUrl?: string;
}

export interface FacebookStoryMention {
  id: string; // User or Page ID
  x: number; // X coordinate (0-1)
  y: number; // Y coordinate (0-1)
}

export interface FacebookStoryHashtag {
  hashtag: string;
  x: number;
  y: number;
}

export interface FacebookStoryPoll {
  question: string;
  option1: string;
  option2: string;
  x: number;
  y: number;
}

export interface FacebookStorySlider {
  question: string;
  emoji?: string;
  x: number;
  y: number;
}

export interface FacebookStoryInteractiveElements {
  mentions?: FacebookStoryMention[];
  hashtags?: FacebookStoryHashtag[];
  polls?: FacebookStoryPoll[];
  sliders?: FacebookStorySlider[];
  link?: FacebookStoryLink;
}

export interface FacebookStoryOptions {
  media: FacebookStoryMedia;
  interactive?: FacebookStoryInteractiveElements;
  audienceRestriction?: "everyone" | "friends" | "custom";
  customAudience?: string[]; // User IDs for custom audience
  locationTag?: {
    placeId: string;
    coordinateX?: number;
    coordinateY?: number;
  };
  allowResharing?: boolean;
  hideFromTimeline?: boolean;
}

export interface FacebookStoryResponse {
  id: string;
  createdTime: string;
  expiresAt: string;
  permalink?: string;
  insights?: {
    reach?: number;
    impressions?: number;
    replies?: number;
    shares?: number;
    tapsForward?: number;
    tapsBack?: number;
    exits?: number;
  };
}

export class FacebookStoriesApi {
  private apiClient: FacebookApiClient;

  constructor(credentials: FacebookCredentials) {
    this.apiClient = new FacebookApiClient(credentials);
  }

  /**
   * @method createStory
   * @description Creates and publishes a Facebook Story with a POST to the page's `/stories`
   *   edge. A media URL starting with `http` is first uploaded as unpublished media; any other
   *   value is used as the existing media id. Mentions, hashtags, link, audience restriction
   *   ("friends" or "custom" with a non-empty audience), location and the reshare and timeline
   *   flags are sent when set; only the first poll and the first slider are sent.
   * @param options - The media, and the optional interactive elements, audience, location and
   *   flags
   * @returns The story id and permalink from the response, with a creation time taken from
   *   the local clock and an expiry 24 hours later; the promise rejects when the upload or the
   *   Graph API request fails.
   */
  async createStory(options: FacebookStoryOptions): Promise<FacebookStoryResponse> {
    // First upload the media if it's a URL
    let mediaId: string;

    if (options.media.url.startsWith("http")) {
      const uploadResult = await this.apiClient.uploadUnpublishedMedia(
        options.media.url,
        options.media.mediaType
      );
      mediaId = uploadResult.id;
    } else {
      mediaId = options.media.id;
    }

    // Prepare story data
    const storyData: Record<string, unknown> = {
      media_fbid: mediaId,
    };

    // Add interactive elements
    if (options.interactive) {
      if (options.interactive.mentions?.length) {
        storyData.tags = options.interactive.mentions.map((mention) => ({
          tag_uid: mention.id,
          x: mention.x,
          y: mention.y,
        }));
      }

      if (options.interactive.hashtags?.length) {
        storyData.hashtags = options.interactive.hashtags.map((hashtag) => ({
          hashtag: hashtag.hashtag,
          x: hashtag.x,
          y: hashtag.y,
        }));
      }

      if (options.interactive.polls && options.interactive.polls.length > 0) {
        const poll = options.interactive.polls[0];
        if (poll) {
          storyData.polls = [
            {
              question: poll.question,
              option_1: poll.option1,
              option_2: poll.option2,
              x: poll.x,
              y: poll.y,
            },
          ];
        }
      }

      if (options.interactive.sliders && options.interactive.sliders.length > 0) {
        const slider = options.interactive.sliders[0];
        if (slider) {
          storyData.sliders = [
            {
              question: slider.question,
              emoji: slider.emoji || "👍",
              x: slider.x,
              y: slider.y,
            },
          ];
        }
      }

      if (options.interactive.link) {
        storyData.link = {
          url: options.interactive.link.url,
          display_url: options.interactive.link.displayUrl,
        };
      }
    }

    // Add audience restrictions
    if (options.audienceRestriction === "friends") {
      storyData.privacy = { value: "FRIENDS" };
    } else if (options.audienceRestriction === "custom" && options.customAudience?.length) {
      storyData.privacy = {
        value: "CUSTOM",
        allow: options.customAudience.join(","),
      };
    }

    // Add location tag
    if (options.locationTag) {
      storyData.place = options.locationTag.placeId;
      if (
        options.locationTag.coordinateX !== undefined &&
        options.locationTag.coordinateY !== undefined
      ) {
        storyData.coordinates = {
          latitude: options.locationTag.coordinateX,
          longitude: options.locationTag.coordinateY,
        };
      }
    }

    // Add story-specific options
    if (options.allowResharing !== undefined) {
      storyData.allow_story_reshare = options.allowResharing;
    }

    if (options.hideFromTimeline !== undefined) {
      storyData.hide_from_timeline = options.hideFromTimeline;
    }

    // Create the story using Facebook Graph API
    const response = await this.apiClient.makeApiRequest(
      `/${this.apiClient.credentials.pageId}/stories`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(storyData),
      }
    );

    const result = await response.json();

    // Calculate expiration time (24 hours from creation)
    const createdTime = new Date();
    const expiresAt = new Date(createdTime.getTime() + 24 * 60 * 60 * 1000);

    return {
      id: result.id,
      createdTime: createdTime.toISOString(),
      expiresAt: expiresAt.toISOString(),
      permalink: result.permalink_url,
    };
  }

  /**
   * @method getActiveStories
   * @description Lists the page's stories with a GET on the `/stories` edge, requesting the id,
   *   creation time and permalink. The expiry of each story is computed as 24 hours after its
   *   creation time.
   * @returns One entry per story the Graph API returns, an empty list when it returns none;
   *   the promise rejects when the request fails.
   */
  async getActiveStories(): Promise<FacebookStoryResponse[]> {
    const response = await this.apiClient.makeApiRequest(
      `/${this.apiClient.credentials.pageId}/stories?fields=id,created_time,permalink_url`
    );

    const data = await response.json();

    return (data.data || []).map(
      (story: { id: string; created_time: string; permalink_url?: string }) => {
        const createdTime = new Date(story.created_time);
        const expiresAt = new Date(createdTime.getTime() + 24 * 60 * 60 * 1000);

        return {
          id: story.id,
          createdTime: story.created_time,
          expiresAt: expiresAt.toISOString(),
          ...(story.permalink_url ? { permalink: story.permalink_url } : {}),
        };
      }
    );
  }

  /**
   * @method deleteStory
   * @description Deletes a story with a DELETE on its Graph API node. A failure is logged and
   *   reported as `false` instead of being raised.
   * @param storyId - The Graph API id of the story
   * @returns `true` when the response reports success, `false` otherwise or when the request
   *   fails.
   */
  async deleteStory(storyId: string): Promise<boolean> {
    try {
      const response = await this.apiClient.makeApiRequest(`/${storyId}`, {
        method: "DELETE",
      });

      const result = await response.json();
      return result.success === true;
    } catch (error) {
      logger.error({ err: error }, "Failed to delete story");
      return false;
    }
  }

  /**
   * @method getStoryViewers
   * @description Reads the viewers of a story with a GET on its `story_viewers` edge, which
   *   may need extra permissions. A failure is logged as a warning and not raised.
   * @param storyId - The Graph API id of the story
   * @returns The id, name and, when present, profile picture URL of each viewer; an empty list
   *   when the request fails.
   */
  async getStoryViewers(
    storyId: string
  ): Promise<Array<{ id: string; name: string; profilePicture?: string }>> {
    try {
      const response = await this.apiClient.makeApiRequest(
        `/${storyId}/story_viewers?fields=id,name,picture`
      );

      const data = await response.json();

      return (data.data || []).map(
        (viewer: { id: string; name: string; picture?: { data?: { url?: string } } }) => ({
          id: viewer.id,
          name: viewer.name,
          ...(viewer.picture?.data?.url ? { profilePicture: viewer.picture.data.url } : {}),
        })
      );
    } catch (error) {
      logger.warn(
        { err: error },
        "Failed to get story viewers (may require additional permissions)"
      );
      return [];
    }
  }

  /**
   * @method isStoryActive
   * @description Says whether a story is still inside its 24-hour lifetime, by comparing the
   *   local clock with its creation time plus 24 hours. It makes no API call.
   * @param storyCreatedTime - The story's creation time, as a date or a date string
   * @returns `true` while the current time is before the expiry.
   */
  isStoryActive(storyCreatedTime: string | Date): boolean {
    const createdTime =
      typeof storyCreatedTime === "string" ? new Date(storyCreatedTime) : storyCreatedTime;

    const now = new Date();
    const expirationTime = new Date(createdTime.getTime() + 24 * 60 * 60 * 1000);

    return now < expirationTime;
  }

  /**
   * @method getStoryLimits
   * @description Returns the story limits this service assumes: 100 stories per day, videos up
   *   to 120 seconds, files up to 100 MB, and four accepted MIME types. The values are
   *   constants and no API call is made.
   * @returns The daily story cap, the maximum video duration in seconds, the maximum file size
   *   in bytes and the supported MIME types.
   */
  async getStoryLimits(): Promise<{
    maxStoriesPerDay: number;
    maxDuration: number; // in seconds for videos
    maxFileSize: number; // in bytes
    supportedFormats: string[];
  }> {
    return {
      maxStoriesPerDay: 100, // Facebook's typical limit
      maxDuration: 120, // 2 minutes for videos
      maxFileSize: 100 * 1024 * 1024, // 100MB
      supportedFormats: ["image/jpeg", "image/png", "video/mp4", "video/mov"],
    };
  }
}
