/**
 * Threading Integration Test - Canonical Post Flow
 *
 * Tests the proper architecture:
 * CanonicalPost → ProviderAdapter.render() → ThreadPlan
 *
 * This validates the ports & adapters pattern for threading.
 *
 * @file threading.canonical.integration.test.ts
 * @description Tests for Threading Canonical Flow
 * @layer infrastructure
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createXAdapter } from "@providers/x";
import type { CanonicalPost } from "@shared/types";

const xAdapter = createXAdapter();

describe("Threading Canonical Flow", () => {
  const longBody =
    "This is a comprehensive test of our threading system. The content is intentionally long to trigger automatic thread creation. ".repeat(
      20
    );

  describe("Content Rendering", () => {
    it("should render short content as single tweet", () => {
      const shortPost: CanonicalPost = {
        id: "test-post-1",
        projectId: "test-project-1",
        locale: "en",
        body: "This is a short tweet that fits in 280 characters.",
        tags: ["testing"],
      };

      const shortRendered = xAdapter.render(shortPost);

      assert.ok(
        shortRendered.ok,
        `Failed to render short post: ${shortRendered.ok ? "" : shortRendered.error}`
      );
      assert.strictEqual(
        shortRendered.value.type,
        "single",
        `Expected single tweet, got ${shortRendered.value.type}`
      );
    });

    it("should render long content as thread", () => {
      const longPost: CanonicalPost = {
        id: "test-post-2",
        projectId: "test-project-1",
        locale: "en",
        body: longBody,
        title: "Threading Test Post",
        tags: ["testing", "threads", "x"],
      };

      const longRendered = xAdapter.render(longPost);

      assert.ok(
        longRendered.ok,
        `Failed to render long post: ${longRendered.ok ? "" : longRendered.error}`
      );
      assert.strictEqual(
        longRendered.value.type,
        "thread",
        `Expected thread, got ${longRendered.value.type}`
      );

      const threadPlan = longRendered.value.content;
      assert.ok(
        typeof threadPlan === "object" && "needsThreading" in threadPlan,
        "Invalid thread plan structure"
      );
      assert.ok(threadPlan.needsThreading, "Long content should need threading");
      assert.ok(
        threadPlan.tweets && threadPlan.tweets.length > 1,
        `Expected multiple tweets, got ${threadPlan.tweets?.length || 0}`
      );
    });
  });
});
