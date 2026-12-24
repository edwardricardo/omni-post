/**
 * @file shortsTypes.ts
 * @description Type definitions, constants, and the shared circuit breaker instance used by
 *              YouTubeShortsService for uploads.
 * @layer infrastructure
 */

import client from "prom-client";
import { createExternalApiCircuitBreaker } from "@adapters/external-apis";

export interface ShortsUploadRequest {
  title: string;
  description: string;
  videoUrl: string;
  privacy: "public" | "private" | "unlisted";
  tags?: string[];
  categoryId?: string;
  thumbnailUrl?: string;
  endScreen?: {
    enabled: boolean;
    duration: number; // seconds from end
    elements?: Array<{
      type: "video" | "subscribe" | "channel";
      videoId?: string;
      channelId?: string;
    }>;
  };
  optimization?: {
    audienceRetention: boolean;
    clickThroughOptimization: boolean;
    engagementOptimization: boolean;
  };
}

export interface ShortsResponse {
  id: string;
  title: string;
  description: string;
  publishedAt: string;
  channelId: string;
  thumbnailUrl?: string;
  duration: number;
  viewCount: number;
  likeCount: number;
  commentCount: number;
  isShort: boolean;
  shortsMetrics?: {
    impressions: number;
    clickThroughRate: number;
    averageViewPercentage: number;
    subscribersFromShort: number;
    shareCount: number;
  };
}

export const registry = new client.Registry();
export const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);
