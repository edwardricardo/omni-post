/**
 * @file playlistTypes.ts
 * @description Type definitions, interfaces, and shared constants for the YouTube playlist manager.
 * Provides the data contracts used by YouTubePlaylistManager and its consumers.
 * @layer infrastructure
 */

import client from "prom-client";
import { createExternalApiCircuitBreaker } from "@adapters/external-apis";

export interface PlaylistItem {
  id: string;
  videoId: string;
  title: string;
  description: string;
  channelTitle: string;
  publishedAt: string;
  position: number;
  thumbnailUrl?: string;
  duration?: string;
  privacy: "public" | "private" | "unlisted";
  note?: string;
  startAt?: number; // seconds
  endAt?: number; // seconds
}

export const registry = new client.Registry();
export const circuitBreaker = createExternalApiCircuitBreaker(registry, process.env.REDIS_URL);
