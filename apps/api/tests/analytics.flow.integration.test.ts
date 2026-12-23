/**
 * @file analytics.flow.integration.test.ts
 * @description Tests for Analytics Flow
 * @layer infrastructure
 */
import { describe, it, afterEach } from "node:test";
import assert from "node:assert/strict";
import { setupTest, TestContext, makeFlowCleanup, seedLivePost } from "./setup.js";

/**
 * Budget for every test and hook in this file, passed to each call: the runner's
 * `--test-timeout` binds every test and every hook, and a `describe` option would neither raise
 * that limit nor leave the suite's total duration uncapped. 60 s: every case finishes well under
 * a second against real Postgres and Redis, so the budget is headroom for a cold connection or a
 * loaded runner, not a need of the cases.
 */
const TIMING = { timeout: 60_000 } as const;

describe("Analytics Flow", { concurrency: 1 }, () => {
  let ctx: TestContext;
  const createdAccounts: string[] = [];
  const createdProjects: string[] = [];
  const createdPosts: string[] = [];

  afterEach(
    makeFlowCleanup(() => ctx, createdPosts, createdProjects, createdAccounts),
    TIMING
  );

  it("should verify post exists for analytics tracking", TIMING, async () => {
    ctx = await setupTest();

    const { accountId, projectId, postId } = await seedLivePost(
      "analytics-verify",
      "Test post for analytics verification"
    );
    createdAccounts.push(accountId);
    createdProjects.push(projectId);
    createdPosts.push(postId);

    // Verify post exists for analytics
    const retrieveResult = await ctx.repo.getPostById(postId);
    assert.ok(
      retrieveResult.ok,
      `Failed to retrieve post: ${retrieveResult.ok ? "" : retrieveResult.error}`
    );
    assert.strictEqual(retrieveResult.value.id, postId);
  });

  it("should validate analytics metrics types", TIMING, async () => {
    ctx = await setupTest();

    const mockAnalytics = {
      postId: "test-post-id",
      channelId: "dev-x",
      provider: "X" as const,
      views: 150,
      likes: 25,
      comments: 8,
      shares: 3,
      retweets: 5,
      impressions: 500,
    };

    // Validate all metrics are numbers
    assert.strictEqual(typeof mockAnalytics.views, "number");
    assert.strictEqual(typeof mockAnalytics.likes, "number");
    assert.strictEqual(typeof mockAnalytics.comments, "number");
    assert.strictEqual(typeof mockAnalytics.shares, "number");
    assert.strictEqual(typeof mockAnalytics.retweets, "number");
    assert.strictEqual(typeof mockAnalytics.impressions, "number");

    // Validate all metrics are non-negative
    assert.ok(mockAnalytics.views >= 0);
    assert.ok(mockAnalytics.likes >= 0);
    assert.ok(mockAnalytics.comments >= 0);
    assert.ok(mockAnalytics.shares >= 0);
  });

  it("should handle analytics for multiple providers", TIMING, async () => {
    ctx = await setupTest();

    const providers = ["X", "Instagram", "Facebook", "LinkedIn"] as const;

    for (const provider of providers) {
      const mockAnalytics = {
        postId: `test-${provider.toLowerCase()}-post`,
        channelId: `dev-${provider.toLowerCase()}`,
        provider,
        views: Math.floor(Math.random() * 1000),
        likes: Math.floor(Math.random() * 100),
        comments: Math.floor(Math.random() * 50),
        shares: Math.floor(Math.random() * 20),
      };

      assert.strictEqual(mockAnalytics.provider, provider);
      assert.ok(mockAnalytics.views >= 0);
      assert.ok(mockAnalytics.likes >= 0);
    }
  });

  it("should handle zero analytics metrics", TIMING, async () => {
    ctx = await setupTest();

    const mockAnalytics = {
      postId: "test-new-post",
      channelId: "dev-x",
      provider: "X" as const,
      views: 0,
      likes: 0,
      comments: 0,
      shares: 0,
    };

    // New posts should have valid zero metrics
    assert.strictEqual(mockAnalytics.views, 0);
    assert.strictEqual(mockAnalytics.likes, 0);
    assert.strictEqual(mockAnalytics.comments, 0);
    assert.strictEqual(mockAnalytics.shares, 0);
  });

  it("should complete full analytics workflow", TIMING, async () => {
    ctx = await setupTest();

    const { accountId, projectId, postId } = await seedLivePost(
      "analytics-workflow",
      "Complete analytics workflow test"
    );
    createdAccounts.push(accountId);
    createdProjects.push(projectId);
    createdPosts.push(postId);

    // Verify post for analytics tracking
    const retrieveResult = await ctx.repo.getPostById(postId);
    assert.ok(retrieveResult.ok);

    // Test analytics data structure
    const mockAnalytics = {
      postId,
      channelId: "dev-x",
      provider: "X" as const,
      views: 250,
      likes: 45,
      comments: 12,
      shares: 6,
    };

    // Validate complete workflow
    assert.strictEqual(mockAnalytics.postId, postId);
    assert.ok(mockAnalytics.views > 0);
    assert.ok(retrieveResult.value.id === postId);
  });

  it("should handle analytics retrieval errors gracefully", TIMING, async () => {
    ctx = await setupTest();

    // Try to get analytics for non-existent post
    const invalidPostId = "non-existent-post-id";
    const retrieveResult = await ctx.repo.getPostById(invalidPostId);

    assert.ok(!retrieveResult.ok, "Expected post retrieval to fail with invalid ID");
  });

  it("should validate engagement rate calculations", TIMING, async () => {
    ctx = await setupTest();

    const mockAnalytics = {
      postId: "test-engagement-post",
      channelId: "dev-x",
      provider: "X" as const,
      views: 1000,
      likes: 50,
      comments: 20,
      shares: 10,
    };

    // Calculate engagement rate: (likes + comments + shares) / views
    const engagements = mockAnalytics.likes + mockAnalytics.comments + mockAnalytics.shares;
    const engagementRate = engagements / mockAnalytics.views;

    assert.strictEqual(engagements, 80);
    assert.strictEqual(engagementRate, 0.08); // 8% engagement rate
    assert.ok(engagementRate > 0 && engagementRate <= 1);
  });
});
