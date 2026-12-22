/**
 * @file EventService.post-channel.test.ts
 * @description Tests for createChannelEvent
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
import { createChannelEvent } from "../../src/events/EventService.js";

/** Channel event types the factory is exercised with; it takes any type string. */
const CHANNEL_CONNECTED = "channel.connected";
const CHANNEL_DISCONNECTED = "channel.disconnected";
const CHANNEL_RATE_LIMIT_REACHED = "channel.rate-limit-reached";

// ============================================================================
// createChannelEvent Tests
// ============================================================================

describe("createChannelEvent", () => {
  describe("Event Structure Validation", () => {
    it("should create event with aggregateType 'Channel'", () => {
      const event = createChannelEvent(
        CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        { provider: "twitter", externalId: "tw-789" },
        { source: "OAuth" }
      );

      expect(event.aggregateType).toBe("Channel");
      expect(event.aggregateId).toBe("ch-123");
      expect(event.type).toBe(CHANNEL_CONNECTED);
    });

    it("should generate unique IDs for different channel events", () => {
      const event1 = createChannelEvent(
        CHANNEL_CONNECTED,
        "ch-123",
        "project-456",
        {},
        { source: "OAuth" }
      );
      const event2 = createChannelEvent(
        CHANNEL_DISCONNECTED,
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
        CHANNEL_CONNECTED,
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
        CHANNEL_CONNECTED,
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
      const data = {
        provider: "instagram",
        externalId: "ig-789",
        name: "@testaccount",
        connectedAt: new Date(),
        permissions: ["read", "write"],
      };
      const event = createChannelEvent(CHANNEL_CONNECTED, "ch-123", "project-456", data, {
        source: "OAuth",
      });

      expect(event.type).toBe(CHANNEL_CONNECTED);
      expect(event.data).toStrictEqual({ channelId: "ch-123", projectId: "project-456", ...data });
    });

    it("should create CHANNEL_DISCONNECTED events correctly", () => {
      const data = { provider: "facebook", reason: "Token expired", disconnectedAt: new Date() };
      const event = createChannelEvent(CHANNEL_DISCONNECTED, "ch-123", "project-456", data, {
        source: "Worker",
      });

      expect(event.type).toBe(CHANNEL_DISCONNECTED);
      expect(event.data).toStrictEqual({ channelId: "ch-123", projectId: "project-456", ...data });
    });

    it("should create CHANNEL_RATE_LIMIT_REACHED events correctly", () => {
      const data = {
        provider: "twitter",
        limitType: "posts_per_hour",
        resetAt: new Date(Date.now() + 3600000),
        requestCount: 100,
      };
      const event = createChannelEvent(CHANNEL_RATE_LIMIT_REACHED, "ch-123", "project-456", data, {
        source: "RateLimiter",
      });

      expect(event.type).toBe(CHANNEL_RATE_LIMIT_REACHED);
      expect(event.data).toStrictEqual({ channelId: "ch-123", projectId: "project-456", ...data });
    });
  });

  describe("Metadata Propagation", () => {
    it("should handle OAuth source events", () => {
      const event = createChannelEvent(
        CHANNEL_CONNECTED,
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
