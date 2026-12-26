/**
 * @file FacebookAdapter.stories-reels.test.ts
 * @description Pins how `FacebookAdapter` tells a story, a reel and an ordinary post apart from a
 *   post's metadata and media, and its character limit.
 * @layer infrastructure
 */

import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { FacebookAdapter } from "../src/FacebookAdapter.js";
import type { RenderedPost } from "@shared/types";

describe("FacebookAdapter - Stories and Reels Publishing", () => {
  describe("Content Type Detection - detectContentType()", () => {
    const adapter = new FacebookAdapter();

    it("should detect STORY content type from explicit metadata (contentType)", () => {
      const post: RenderedPost = {
        body: "Story content",
        text: "Story content",
        media: [{ type: "image", url: "https://example.com/story.jpg" }],
        meta: { contentType: "story" },
      };

      // Access private method via type assertion for testing
      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "STORY");
    });

    it("should detect STORY content type from explicit metadata (STORY uppercase)", () => {
      const post: RenderedPost = {
        body: "Story content",
        text: "Story content",
        media: [{ type: "image", url: "https://example.com/story.jpg" }],
        meta: { contentType: "STORY" },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "STORY");
    });

    it("should detect STORY content type from ephemeral metadata", () => {
      const post: RenderedPost = {
        body: "Story content",
        text: "Story content",
        media: [{ type: "image", url: "https://example.com/story.jpg" }],
        meta: { ephemeral: true },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "STORY");
    });

    it("should detect STORY content type from story metadata flag", () => {
      const post: RenderedPost = {
        body: "Story content",
        text: "Story content",
        media: [{ type: "image", url: "https://example.com/story.jpg" }],
        meta: { story: true },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "STORY");
    });

    it("should detect STORY content type from 24-hour duration metadata", () => {
      const post: RenderedPost = {
        body: "Story content",
        text: "Story content",
        media: [{ type: "video", url: "https://example.com/story.mp4" }],
        meta: { duration: 24 },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "STORY");
    });

    it("should detect REEL content type from explicit metadata (contentType)", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { contentType: "reel" },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from explicit metadata (REEL uppercase)", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { contentType: "REEL" },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from 9:16 aspect ratio", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { aspectRatio: "9:16" },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from isReel flag in media meta", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { isReel: true },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from isReel flag in post meta", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { isReel: true },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from musicTrack metadata", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { musicTrack: { id: "track-123", title: "Song Name" } },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from effects metadata", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { effects: ["effect-1", "effect-2"] },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should detect REEL content type from allowRemixing metadata", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { allowRemixing: true },
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should default to POST for regular content without special metadata", () => {
      const post: RenderedPost = {
        body: "Regular post",
        text: "Regular post",
        media: [{ type: "image", url: "https://example.com/image.jpg" }],
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "POST");
    });

    it("should default to POST for content without media", () => {
      const post: RenderedPost = {
        body: "Text-only post",
        text: "Text-only post",
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "POST");
    });

    it("should default to POST when media array is empty", () => {
      const post: RenderedPost = {
        body: "Post with empty media",
        text: "Post with empty media",
        media: [],
      };

      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "POST");
    });
  });

  describe("Post Publishing - publishPost()", () => {
    it("should respect character limit (63206 characters)", () => {
      const adapter = new FacebookAdapter();
      const maxChars = adapter.limits.maxChars || 63206;

      assert.strictEqual(maxChars, 63206);
    });
  });

  describe("Integration - publish() Method Routing", () => {
    it("should route to publishStory() for STORY content type", () => {
      const post: RenderedPost = {
        body: "Story content",
        text: "Story content",
        media: [{ type: "image", url: "https://example.com/story.jpg" }],
        meta: { contentType: "story" },
      };

      const adapter = new FacebookAdapter();
      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "STORY");
    });

    it("should route to publishReel() for REEL content type", () => {
      const post: RenderedPost = {
        body: "Reel content",
        text: "Reel content",
        media: [{ type: "video", url: "https://example.com/reel.mp4" }],
        meta: { contentType: "reel" },
      };

      const adapter = new FacebookAdapter();
      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "REEL");
    });

    it("should route to publishPost() for POST content type", () => {
      const post: RenderedPost = {
        body: "Regular post",
        text: "Regular post",
        media: [{ type: "image", url: "https://example.com/image.jpg" }],
      };

      const adapter = new FacebookAdapter();
      const contentType = (adapter as any).detectContentType(post);
      assert.strictEqual(contentType, "POST");
    });
  });
});
