/**
 * X/Twitter Provider Threading Tests
 *
 * Tests X/Twitter-specific threading functionality including:
 * - Content rendering for X platform
 * - Credential validation
 * - Provider limits (280 chars, thread length, media)
 *
 * @file threading.xprovider.integration.test.ts
 * @description Tests for X/Twitter Provider Threading
 * @layer infrastructure
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createXAdapter } from "@providers/x";
import type { CanonicalPost } from "@shared/types";

const xAdapter = createXAdapter();

describe("X/Twitter Provider Threading", () => {
  const longContent =
    "This is a very long post that definitely exceeds the character limit and should be split into multiple tweets. ".repeat(
      15
    );

  describe("Content Rendering", () => {
    it("should render short content as single tweet", () => {
      const shortPost: CanonicalPost = {
        id: "test-1",
        projectId: "dev",
        locale: "es",
        body: "Hello world! This is a short post for testing.",
        tags: [],
        media: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = xAdapter.render(shortPost);

      assert.ok(result.ok, `Expected render to succeed: ${result.ok ? "" : result.error}`);
      assert.strictEqual(
        result.value.type,
        "single",
        `Expected single content, got ${result.value.type}`
      );
    });

    it("should render long content as thread", () => {
      const longPost: CanonicalPost = {
        id: "test-2",
        projectId: "dev",
        locale: "es",
        body: longContent,
        tags: [],
        media: [],
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      const result = xAdapter.render(longPost);

      assert.ok(result.ok, `Expected render to succeed: ${result.ok ? "" : result.error}`);
      assert.strictEqual(
        result.value.type,
        "thread",
        `Expected thread content, got ${result.value.type}`
      );

      const threadPlan = result.value.content as any;
      assert.ok(threadPlan.needsThreading, "Long content should need threading");
      assert.ok(
        threadPlan.tweets.length > 1,
        `Expected multiple tweets, got ${threadPlan.tweets.length}`
      );
    });
  });

  describe("Credential Validation", () => {
    it("should fail validation with placeholder credentials", async () => {
      const credValidation = await xAdapter.validateCredentials({
        apiKey: "test",
        apiSecret: "test",
        bearerToken: "test",
      });

      assert.ok(!credValidation.ok, "Expected credential validation to fail with test credentials");
      assert.ok(credValidation.error, "Should have error message for invalid credentials");
    });

    it("should fail validation with empty credentials", async () => {
      const credValidation = await xAdapter.validateCredentials({
        apiKey: "",
        apiSecret: "",
        bearerToken: "",
      });

      assert.ok(!credValidation.ok, "Should fail with empty credentials");
    });
  });

  describe("Provider Limits", () => {
    it("should have correct character limit", () => {
      assert.strictEqual(
        xAdapter.limits.maxChars,
        280,
        `Expected maxChars to be 280, got ${xAdapter.limits.maxChars}`
      );
    });

    it("should have maximum tweets per thread limit", () => {
      assert.strictEqual(
        xAdapter.limits.maxPostsPerThread,
        25,
        `Expected maxPostsPerThread to be 25, got ${xAdapter.limits.maxPostsPerThread}`
      );
    });

    it("should have correct media limits", () => {
      assert.ok(xAdapter.limits.maxMediaPerPost, "Should have max media per post limit");
      assert.ok(
        xAdapter.limits.maxMediaPerPost >= 4,
        "Should support at least 4 media items per tweet"
      );
    });
  });
});
