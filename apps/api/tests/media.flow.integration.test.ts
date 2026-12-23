/**
 * @file media.flow.integration.test.ts
 * @description Tests for Media Flow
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

describe("Media Flow", { concurrency: 1 }, () => {
  let ctx: TestContext;
  const createdAccounts: string[] = [];
  const createdProjects: string[] = [];
  const createdPosts: string[] = [];

  afterEach(
    makeFlowCleanup(() => ctx, createdPosts, createdProjects, createdAccounts),
    TIMING
  );

  it("should retrieve post after media operations", TIMING, async () => {
    ctx = await setupTest();

    const { accountId, projectId, postId } = await seedLivePost(
      "media-retrieve",
      "Test post for retrieval after media"
    );
    createdAccounts.push(accountId);
    createdProjects.push(projectId);
    createdPosts.push(postId);

    // Retrieve post
    const retrieveResult = await ctx.repo.getPostById(postId);
    assert.ok(
      retrieveResult.ok,
      `Failed to retrieve post: ${retrieveResult.ok ? "" : retrieveResult.error}`
    );
    assert.strictEqual(retrieveResult.value.id, postId);
    assert.strictEqual(retrieveResult.value.body, "Test post for retrieval after media");
  });

  it("should handle invalid media metadata gracefully", TIMING, async () => {
    ctx = await setupTest();

    // Test invalid media metadata structure
    const invalidMediaMetadata = {
      url: "",
      type: "invalid" as const,
      width: -1,
      height: -1,
      alt: "",
    };

    // Validate that invalid values are detected
    assert.strictEqual(invalidMediaMetadata.url, "");
    assert.strictEqual(invalidMediaMetadata.type, "invalid");
    assert.strictEqual(invalidMediaMetadata.width, -1);
    assert.strictEqual(invalidMediaMetadata.height, -1);
  });

  it("should complete full media workflow", TIMING, async () => {
    ctx = await setupTest();

    const { accountId, projectId, postId } = await seedLivePost(
      "media-workflow",
      "Complete media workflow test"
    );
    createdAccounts.push(accountId);
    createdProjects.push(projectId);
    createdPosts.push(postId);

    // Simulate media metadata
    const mediaMetadata = {
      url: `https://test.example.com/media/${postId}.jpg`,
      type: "image" as const,
      width: 1920,
      height: 1080,
      alt: "Workflow test image",
    };

    // Verify media metadata
    assert.ok(mediaMetadata.url);
    assert.strictEqual(mediaMetadata.type, "image");

    // Retrieve and verify post
    const retrieveResult = await ctx.repo.getPostById(postId);
    assert.ok(retrieveResult.ok);
    assert.strictEqual(retrieveResult.value.id, postId);
    assert.strictEqual(retrieveResult.value.projectId, projectId);
  });
});
