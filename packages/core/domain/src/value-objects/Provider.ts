/**
 * @file Provider.ts
 * @description Value object representing a social media provider — immutable, validated on construction, with platform capabilities and feature constraints.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { InvalidValueError } from "../errors/index.js";

/**
 * Supported provider types (matches Prisma enum)
 */
export const PROVIDERS = {
  X: "X",
  INSTAGRAM: "INSTAGRAM",
  FACEBOOK: "FACEBOOK",
  YOUTUBE: "YOUTUBE",
  TIKTOK: "TIKTOK",
  LINKEDIN: "LINKEDIN",
  TELEGRAM: "TELEGRAM",
  SNAPCHAT: "SNAPCHAT",
  PINTEREST: "PINTEREST",
  BLUESKY: "BLUESKY",
  THREADS: "THREADS",
} as const;

export type ProviderType = (typeof PROVIDERS)[keyof typeof PROVIDERS];

/**
 * Provider capabilities
 */
export interface ProviderCapabilities {
  supportsImages: boolean;
  supportsVideos: boolean;
  supportsGifs: boolean;
  supportsThreads: boolean;
  supportsStories: boolean;
  supportsReels: boolean;
  supportsScheduling: boolean;
  supportsCarousel: boolean;
  supportsHashtags: boolean;
  supportsMentions: boolean;
  supportsLinks: boolean;
  supportsPolls: boolean;
  maxCharacters: number;
  maxImages: number;
  maxVideoDurationSeconds: number;
}

/**
 * Provider-specific capabilities
 */
const PROVIDER_CAPABILITIES: Record<ProviderType, ProviderCapabilities> = {
  [PROVIDERS.X]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: true,
    supportsThreads: true,
    supportsStories: false,
    supportsReels: false,
    supportsScheduling: true,
    supportsCarousel: false,
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: true,
    maxCharacters: 280,
    maxImages: 4,
    maxVideoDurationSeconds: 140,
  },
  [PROVIDERS.INSTAGRAM]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: false,
    supportsThreads: false,
    supportsStories: true,
    supportsReels: true,
    supportsScheduling: true,
    supportsCarousel: true,
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: false, // Only in bio
    supportsPolls: false,
    maxCharacters: 2200,
    maxImages: 10,
    maxVideoDurationSeconds: 60,
  },
  [PROVIDERS.FACEBOOK]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: true,
    supportsThreads: false,
    supportsStories: true,
    supportsReels: true,
    supportsScheduling: true,
    supportsCarousel: true,
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: true,
    maxCharacters: 63206,
    maxImages: 10,
    maxVideoDurationSeconds: 14400, // 240 minutes
  },
  [PROVIDERS.YOUTUBE]: {
    supportsImages: false, // Thumbnails only
    supportsVideos: true,
    supportsGifs: false,
    supportsThreads: false,
    supportsStories: false,
    supportsReels: true, // Shorts
    supportsScheduling: true,
    supportsCarousel: false,
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: true,
    maxCharacters: 5000,
    maxImages: 0,
    maxVideoDurationSeconds: 43200, // 12 hours
  },
  [PROVIDERS.TIKTOK]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: false,
    supportsThreads: false,
    supportsStories: false,
    supportsReels: false, // TikTok IS short-form video
    supportsScheduling: true,
    supportsCarousel: true, // Photo carousels
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: false, // Only for verified accounts
    supportsPolls: false,
    maxCharacters: 2200,
    maxImages: 35,
    maxVideoDurationSeconds: 600, // 10 minutes
  },
  [PROVIDERS.LINKEDIN]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: false,
    supportsThreads: false,
    supportsStories: false,
    supportsReels: false,
    supportsScheduling: false,
    supportsCarousel: true, // Multi-image posts
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: true,
    maxCharacters: 3000,
    maxImages: 20,
    maxVideoDurationSeconds: 600, // 10 minutes
  },
  [PROVIDERS.TELEGRAM]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: true,
    supportsThreads: false,
    supportsStories: false,
    supportsReels: false,
    supportsScheduling: false,
    supportsCarousel: true, // Media groups
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: true,
    maxCharacters: 4096,
    maxImages: 10,
    maxVideoDurationSeconds: 0, // No limit
  },
  [PROVIDERS.SNAPCHAT]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: false,
    supportsThreads: false,
    supportsStories: true,
    supportsReels: false,
    supportsScheduling: false,
    supportsCarousel: false,
    supportsHashtags: false,
    supportsMentions: false,
    supportsLinks: false,
    supportsPolls: false,
    maxCharacters: 250,
    maxImages: 1,
    maxVideoDurationSeconds: 60,
  },
  [PROVIDERS.PINTEREST]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: true,
    supportsThreads: false,
    supportsStories: false,
    supportsReels: false,
    supportsScheduling: false,
    supportsCarousel: false, // Idea Pins deprecated
    supportsHashtags: true,
    supportsMentions: false,
    supportsLinks: true,
    supportsPolls: false,
    maxCharacters: 500, // Pin description limit
    maxImages: 1,
    maxVideoDurationSeconds: 900, // 15 minutes
  },
  [PROVIDERS.BLUESKY]: {
    supportsImages: true,
    supportsVideos: false,
    supportsGifs: false,
    supportsThreads: false,
    supportsStories: false,
    supportsReels: false,
    supportsScheduling: false,
    supportsCarousel: false,
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: false,
    maxCharacters: 300,
    maxImages: 4,
    maxVideoDurationSeconds: 0,
  },
  [PROVIDERS.THREADS]: {
    supportsImages: true,
    supportsVideos: true,
    supportsGifs: true,
    supportsThreads: true,
    supportsStories: false,
    supportsReels: false,
    supportsScheduling: false,
    supportsCarousel: true,
    supportsHashtags: true,
    supportsMentions: true,
    supportsLinks: true,
    supportsPolls: false,
    maxCharacters: 500,
    maxImages: 10,
    maxVideoDurationSeconds: 300,
  },
};

/**
 * Provider display information
 */
const PROVIDER_DISPLAY: Record<ProviderType, { name: string; icon: string; color: string }> = {
  [PROVIDERS.X]: { name: "X (Twitter)", icon: "x", color: "#000000" },
  [PROVIDERS.INSTAGRAM]: { name: "Instagram", icon: "instagram", color: "#E4405F" },
  [PROVIDERS.FACEBOOK]: { name: "Facebook", icon: "facebook", color: "#1877F2" },
  [PROVIDERS.YOUTUBE]: { name: "YouTube", icon: "youtube", color: "#FF0000" },
  [PROVIDERS.TIKTOK]: { name: "TikTok", icon: "tiktok", color: "#000000" },
  [PROVIDERS.LINKEDIN]: { name: "LinkedIn", icon: "linkedin", color: "#0A66C2" },
  [PROVIDERS.TELEGRAM]: { name: "Telegram", icon: "telegram", color: "#26A5E4" },
  [PROVIDERS.SNAPCHAT]: { name: "Snapchat", icon: "snapchat", color: "#FFFC00" },
  [PROVIDERS.PINTEREST]: { name: "Pinterest", icon: "pinterest", color: "#E60023" },
  [PROVIDERS.BLUESKY]: { name: "Bluesky", icon: "bluesky", color: "#0085ff" },
  [PROVIDERS.THREADS]: { name: "Threads", icon: "threads", color: "#000000" },
};

/**
 * Provider - Immutable value object representing a social media platform
 *
 * @example
 * const provider = Provider.fromString('X');
 * if (provider.ok) {
 *   console.log(provider.value.capabilities.supportsThreads); // true
 * }
 */
export class Provider {
  private readonly _type: ProviderType;

  private constructor(type: ProviderType) {
    this._type = type;
  }

  /**
   * @method fromString
   * @description Creates a Provider from its type name, in any letter case.
   * @param value - The provider type name
   * @returns The Provider, or InvalidValueError naming the valid providers
   */
  static fromString(value: string): Result<Provider, InvalidValueError> {
    const upperValue = value.toUpperCase();
    if (!Object.values(PROVIDERS).includes(upperValue as ProviderType)) {
      return err(
        new InvalidValueError(
          "provider",
          value,
          `Invalid provider: "${value}". Valid providers: ${Object.values(PROVIDERS).join(", ")}`
        )
      );
    }
    return ok(new Provider(upperValue as ProviderType));
  }

  /**
   * Get the raw provider type
   */
  get type(): ProviderType {
    return this._type;
  }

  /**
   * Get provider capabilities
   */
  get capabilities(): ProviderCapabilities {
    return { ...PROVIDER_CAPABILITIES[this._type] };
  }

  /**
   * Get display name
   */
  get displayName(): string {
    return PROVIDER_DISPLAY[this._type].name;
  }

  /**
   * Get icon identifier
   */
  get icon(): string {
    return PROVIDER_DISPLAY[this._type].icon;
  }

  /**
   * Get brand color
   */
  get color(): string {
    return PROVIDER_DISPLAY[this._type].color;
  }

  /**
   * @method supportsImages
   * @description Whether the provider accepts images, by its capability matrix.
   * @returns True when the provider accepts images
   */
  supportsImages(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsImages;
  }

  /**
   * @method supportsVideos
   * @description Whether the provider accepts videos, by its capability matrix.
   * @returns True when the provider accepts videos
   */
  supportsVideos(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsVideos;
  }

  /**
   * @method supportsGifs
   * @description Whether the provider accepts GIFs, by its capability matrix.
   * @returns True when the provider accepts GIFs
   */
  supportsGifs(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsGifs;
  }

  /**
   * @method supportsThreads
   * @description Whether the provider accepts threads, by its capability matrix.
   * @returns True when the provider accepts threads
   */
  supportsThreads(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsThreads;
  }

  /**
   * @method supportsStories
   * @description Whether the provider accepts stories, by its capability matrix.
   * @returns True when the provider accepts stories
   */
  supportsStories(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsStories;
  }

  /**
   * @method supportsReels
   * @description Whether the provider accepts reels, by its capability matrix.
   * @returns True when the provider accepts reels
   */
  supportsReels(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsReels;
  }

  /**
   * @method supportsCarousel
   * @description Whether the provider accepts carousels, by its capability matrix.
   * @returns True when the provider accepts carousels
   */
  supportsCarousel(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsCarousel;
  }

  /**
   * @method supportsMentions
   * @description Whether the provider accepts mentions, by its capability matrix.
   * @returns True when the provider accepts mentions
   */
  supportsMentions(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsMentions;
  }

  /**
   * @method supportsLinks
   * @description Whether the provider accepts links, by its capability matrix.
   * @returns True when the provider accepts links
   */
  supportsLinks(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsLinks;
  }

  /**
   * @method supportsPolls
   * @description Whether the provider accepts polls, by its capability matrix.
   * @returns True when the provider accepts polls
   */
  supportsPolls(): boolean {
    return PROVIDER_CAPABILITIES[this._type].supportsPolls;
  }

  /**
   * @method isX
   * @description Whether the provider is X.
   * @returns True when the provider type is X
   */
  isX(): boolean {
    return this._type === PROVIDERS.X;
  }

  /**
   * @method isInstagram
   * @description Whether the provider is Instagram.
   * @returns True when the provider type is Instagram
   */
  isInstagram(): boolean {
    return this._type === PROVIDERS.INSTAGRAM;
  }

  /**
   * @method isFacebook
   * @description Whether the provider is Facebook.
   * @returns True when the provider type is Facebook
   */
  isFacebook(): boolean {
    return this._type === PROVIDERS.FACEBOOK;
  }

  /**
   * @method isYouTube
   * @description Whether the provider is YouTube.
   * @returns True when the provider type is YouTube
   */
  isYouTube(): boolean {
    return this._type === PROVIDERS.YOUTUBE;
  }

  /**
   * @method isTikTok
   * @description Whether the provider is TikTok.
   * @returns True when the provider type is TikTok
   */
  isTikTok(): boolean {
    return this._type === PROVIDERS.TIKTOK;
  }

  /**
   * @method isLinkedIn
   * @description Whether the provider is LinkedIn.
   * @returns True when the provider type is LinkedIn
   */
  isLinkedIn(): boolean {
    return this._type === PROVIDERS.LINKEDIN;
  }

  /**
   * @method isTelegram
   * @description Whether the provider is Telegram.
   * @returns True when the provider type is Telegram
   */
  isTelegram(): boolean {
    return this._type === PROVIDERS.TELEGRAM;
  }

  /**
   * @method isSnapchat
   * @description Whether the provider is Snapchat.
   * @returns True when the provider type is Snapchat
   */
  isSnapchat(): boolean {
    return this._type === PROVIDERS.SNAPCHAT;
  }

  /**
   * @method isPinterest
   * @description Whether the provider is Pinterest.
   * @returns True when the provider type is Pinterest
   */
  isPinterest(): boolean {
    return this._type === PROVIDERS.PINTEREST;
  }

  /**
   * @method isThreads
   * @description Whether the provider is Threads.
   * @returns True when the provider type is Threads
   */
  isThreads(): boolean {
    return this._type === PROVIDERS.THREADS;
  }

  /**
   * @method isValidContentLength
   * @description Check if content length is valid for this provider
   * @param length - The content length in characters
   * @returns True when the length is within the provider's character limit
   */
  isValidContentLength(length: number): boolean {
    return length <= PROVIDER_CAPABILITIES[this._type].maxCharacters;
  }

  /**
   * Get maximum character count
   */
  get maxCharacters(): number {
    return PROVIDER_CAPABILITIES[this._type].maxCharacters;
  }

  /**
   * Get maximum video duration in seconds
   */
  get maxVideoDurationSeconds(): number {
    return PROVIDER_CAPABILITIES[this._type].maxVideoDurationSeconds;
  }

  /**
   * @method equals
   * @description Equality by provider type.
   * @param other - The provider to compare
   * @returns True when both are the same provider type
   */
  equals(other: Provider): boolean {
    return this._type === other._type;
  }

  /**
   * @method toString
   * @description Returns the provider type name.
   * @returns The provider type
   */
  toString(): string {
    return this._type;
  }

  /**
   * @method toJSON
   * @description Serialises the provider with its display data and capabilities.
   * @returns Plain object of the provider
   */
  toJSON(): Record<string, unknown> {
    return {
      type: this._type,
      displayName: this.displayName,
      icon: this.icon,
      color: this.color,
      capabilities: this.capabilities,
    };
  }
}
