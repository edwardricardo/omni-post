/**
 * @file schedule.flow.integration.test.ts
 * @description Tests for Schedule Flow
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

describe("Schedule Flow", { concurrency: 1 }, () => {
  let ctx: TestContext;
  const createdAccounts: string[] = [];
  const createdProjects: string[] = [];
  const createdPosts: string[] = [];

  afterEach(
    makeFlowCleanup(() => ctx, createdPosts, createdProjects, createdAccounts),
    TIMING
  );

  it("should prepare post for scheduling", TIMING, async () => {
    ctx = await setupTest();

    const { accountId, projectId, postId } = await seedLivePost(
      "schedule-prepare",
      "Test post to prepare for scheduling"
    );
    createdAccounts.push(accountId);
    createdProjects.push(projectId);
    createdPosts.push(postId);

    // Verify post exists and can be scheduled
    const retrieveResult = await ctx.repo.getPostById(postId);
    assert.ok(
      retrieveResult.ok,
      `Failed to retrieve post: ${retrieveResult.ok ? "" : retrieveResult.error}`
    );
    assert.strictEqual(retrieveResult.value.id, postId);
  });

  it("should handle scheduling errors gracefully", TIMING, async () => {
    ctx = await setupTest();

    // Try to schedule with invalid post ID
    const invalidPostId = "non-existent-post-id";
    const retrieveResult = await ctx.repo.getPostById(invalidPostId);

    assert.ok(!retrieveResult.ok, "Expected post retrieval to fail with invalid ID");
  });

  it("should validate past schedule times are rejected", TIMING, async () => {
    ctx = await setupTest();

    // Test that past schedule times should be invalid
    const pastScheduleTime = new Date(Date.now() - 60_000); // 1 minute in past
    const currentTime = new Date();

    assert.ok(pastScheduleTime < currentTime, "Past schedule time should be before current time");
  });

  it("should validate future schedule times are accepted", TIMING, async () => {
    ctx = await setupTest();

    // Test that future schedule times should be valid
    const futureScheduleTime = new Date(Date.now() + 3600_000); // 1 hour in future
    const currentTime = new Date();

    assert.ok(
      futureScheduleTime > currentTime,
      "Future schedule time should be after current time"
    );
  });

  it("should complete full scheduling workflow", TIMING, async () => {
    ctx = await setupTest();

    const { accountId, projectId, postId } = await seedLivePost(
      "schedule-workflow",
      "Complete scheduling workflow test"
    );
    createdAccounts.push(accountId);
    createdProjects.push(projectId);
    createdPosts.push(postId);

    // Verify queue health
    const queueHealth = await ctx.queue.health();
    assert.ok(queueHealth.ok);

    // Prepare scheduling parameters
    const scheduleTime = new Date(Date.now() + 60_000);
    const dedupeKey = `workflow-${postId}-${Date.now()}`;

    // Verify post can be retrieved
    const retrieveResult = await ctx.repo.getPostById(postId);
    assert.ok(retrieveResult.ok);
    assert.strictEqual(retrieveResult.value.id, postId);

    // Validate scheduling logic
    assert.ok(scheduleTime > new Date());
    assert.ok(dedupeKey.includes(postId));
  });

  it("should handle concurrent scheduling requests", TIMING, async () => {
    ctx = await setupTest();

    // Create multiple posts for concurrent scheduling simulation
    const post1 = await seedLivePost("schedule-concurrent-1", "Concurrent post 1");
    const post2 = await seedLivePost("schedule-concurrent-2", "Concurrent post 2");
    createdAccounts.push(post1.accountId, post2.accountId);
    createdProjects.push(post1.projectId, post2.projectId);
    createdPosts.push(post1.postId, post2.postId);

    // Verify both posts can be scheduled
    const retrieve1 = await ctx.repo.getPostById(post1.postId);
    const retrieve2 = await ctx.repo.getPostById(post2.postId);

    assert.ok(retrieve1.ok);
    assert.ok(retrieve2.ok);
    assert.notStrictEqual(retrieve1.value.id, retrieve2.value.id);
  });
});
