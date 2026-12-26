/**
 * @file InstagramAdapter.stories-reels.test.ts
 * @description Pins what `InstagramAdapter` declares of itself: its id, its name and description, its
 *   limits and its capabilities.
 * @layer infrastructure
 */

import { describe, it, beforeAll } from "vitest";
import assert from "node:assert/strict";
import { InstagramAdapter } from "../src/InstagramAdapter.js";

describe("InstagramAdapter - Stories and Reels Publishing", () => {
  let adapter: InstagramAdapter;

  beforeAll(() => {
    adapter = new InstagramAdapter();
  });

  describe("Adapter Configuration", () => {
    it("should have correct provider ID", () => {
      assert.strictEqual(adapter.id, "instagram", "Provider ID should be instagram");
    });

    it("should have correct metadata", () => {
      assert.strictEqual(
        adapter.metadata.displayName,
        "Instagram",
        "Display name should be Instagram"
      );
      assert.strictEqual(
        adapter.metadata.description,
        "Share photos, videos, stories and reels on Instagram",
        "Description should mention stories and reels"
      );
    });

    it("should have correct limits for Instagram", () => {
      assert.strictEqual(adapter.limits.maxChars, 2200, "Max chars should be 2200");
      assert.deepStrictEqual(
        adapter.limits.allowedMedia,
        ["image", "video"],
        "Should allow image and video"
      );
      assert.strictEqual(
        adapter.limits.maxMediaPerPost,
        20,
        "Max media per post should be 20 (carousel limit)"
      );
    });

    it("should have correct capabilities", () => {
      assert.strictEqual(adapter.capabilities.publish, true, "Should support publishing");
      assert.strictEqual(
        adapter.capabilities.threading,
        true,
        "Should support threading (carousels)"
      );
      assert.strictEqual(adapter.capabilities.analytics, true, "Should support analytics");
    });
  });
});
