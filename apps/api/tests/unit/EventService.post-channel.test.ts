/**
 * @file EventService.post-channel.test.ts
 * @description Tests for createChannelEvent
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
import { createChannelEvent } from "../../src/events/EventService.js";
import { EVENT_TYPES, validateEvent } from "@shared/types/events.js";

// ============================================================================
// createChannelEvent Tests
// ============================================================================

describe("createChannelEvent", () => {
  describe("Event Structure Validation", () => {
    it("should create event with aggregateType 'Channel'", () => {
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        { provider: "twitter", externalId: "tw-789" },
        { source: "OAuth" }
      );

      expect(event.aggregateType).toBe("Channel");
      expect(event.aggregateId).toBe("ch-123");
      expect(event.type).toBe(EVENT_TYPES.CHANNEL_CONNECTED);
    });

    it("should generate unique IDs for different channel events", () => {
      const event1 = createChannelEvent(
        EVENT_TYPES.CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        {},
        { source: "OAuth" }
      );
      const event2 = createChannelEvent(
        EVENT_TYPES.CHANNEL_DISCONNECTED,
        "ch-123",
        "project-456",
        {},
        { source: "API" }
      );

      expect(event1.id).not.toBe(event2.id);
    });
  });

  describe("Data Merging Logic", () => {
    it("should merge channelId and projectId into data", () => {
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        { provider: "twitter" },
        { source: "OAuth" }
      );

      expect(event.data.channelId).toBe("ch-123");
      expect(event.data.projectId).toBe("project-456");
      expect(event.data.provider).toBe("twitter");
    });

    it("should preserve complex channel data", () => {
      const connectedAt = new Date("2025-01-10T12:00:00Z");
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        {
          provider: "twitter",
          externalId: "tw-789",
          name: "@testuser",
          connectedAt,
          permissions: ["read", "write", "delete"],
        },
        { userId: "user-999", source: "OAuth" }
      );

      expect(event.data.provider).toBe("twitter");
      expect(event.data.externalId).toBe("tw-789");
      expect(event.data.name).toBe("@testuser");
      expect(event.data.connectedAt).toStrictEqual(connectedAt);
      expect(event.data.permissions).toStrictEqual(["read", "write", "delete"]);
    });
  });

  describe("Event Type Variations", () => {
    it("should create CHANNEL_CONNECTED events correctly", () => {
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        {
          provider: "instagram",
          externalId: "ig-789",
          name: "@testaccount",
          connectedAt: new Date(),
          permissions: ["read", "write"],
        },
        { source: "OAuth" }
      );

      expect(validateEvent(event)).toBeTruthy();
    });

    it("should create CHANNEL_DISCONNECTED events correctly", () => {
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_DISCONNECTED,
        "ch-123",
        "project-456",
        {
          provider: "facebook",
          reason: "Token expired",
          disconnectedAt: new Date(),
        },
        { source: "Worker" }
      );

      expect(validateEvent(event)).toBeTruthy();
    });

    it("should create CHANNEL_RATE_LIMIT_REACHED events correctly", () => {
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_RATE_LIMIT_REACHED,
        "ch-123",
        "project-456",
        {
          provider: "twitter",
          limitType: "posts_per_hour",
          resetAt: new Date(Date.now() + 3600000),
          requestCount: 100,
        },
        { source: "RateLimiter" }
      );

      expect(validateEvent(event)).toBeTruthy();
    });
  });

  describe("Metadata Propagation", () => {
    it("should handle OAuth source events", () => {
      const event = createChannelEvent(
        EVENT_TYPES.CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        {},
        { userId: "user-789", source: "OAuth" }
      );

      expect(event.metadata.source).toBe("OAuth");
      expect(event.metadata.userId).toBe("user-789");
    });
  });
});
