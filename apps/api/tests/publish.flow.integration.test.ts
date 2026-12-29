/**
 * Publish Flow Integration Test
 *
 * Tests the critical publish path end-to-end:
 *   create post in DB → create channel → invoke PublishHandler → verify PublishLog
 *
 * Uses real PostgreSQL + Redis (via setupTest) with mock provider adapters
 * from the workers test helpers.
 *
 * @file publish.flow.integration.test.ts
 * @description Tests for Publish Flow
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { setupTest, TestContext } from "./setup.js";
import { PublishHandler } from "../../../apps/workers/src/publishHandler.js";
import {
  createMockProvider,
  createMockInstrumentation,
  createMockDatabaseInstrumentation,
  createTestWorkerMetrics,
  createSilentLogger,
} from "../../../apps/workers/tests/setup.js";
import type {
  PublishRepo,
  PublishProvider,
} from "../../../apps/workers/src/publishHandlerTypes.js";
import type { CanonicalPost, Result } from "@shared/types";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";
import {
  insertAccount,
  insertPost,
  insertPostContent,
  insertProject,
  readTrioTenantColumns,
} from "./integration/helpers/postTrioFixtures.js";

/**
 * Budget for every test and hook in this file, passed to each call: the runner's
 * `--test-timeout` binds every test and every hook, and a `describe` option would neither raise
 * that limit nor leave the suite's total duration uncapped. 60 s: every case finishes well under
 * a second against real Postgres and Redis, so the budget is headroom for a cold connection or a
 * loaded runner, not a need of the cases.
 */
const TIMING = { timeout: 60_000 } as const;

/**
 * Fixture channel. The subject is the publish path end to end; this client plants the post and
 * channel it publishes and reads the PublishLog back.
 */
const prisma = createSeedPrismaClient();

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ts = Date.now();

/**
 * Creates a PublishRepo adapter that wraps ctx.repo for the PublishHandler.
 */
function createPublishRepoFromCtx(ctx: TestContext): PublishRepo {
  const repo = ctx.repo;

  return {
    logPublish: async (input) => {
      return (await repo.logPublish(input)) as Result<unknown, string>;
    },
    getLogByDedupeKey: async (dedupeKey: string) => {
      return (await repo.getLogByDedupeKey(dedupeKey)) as Result<{ status: string } | null, string>;
    },
    getPostById: async (id: string, accountId: string) => {
      return (await repo.getPostById(id, accountId)) as Result<CanonicalPost, string>;
    },
    // Thread methods — stubbed for single-post flow
    createThread: async () =>
      ({
        ok: true,
        value: {
          id: "stub",
          postId: "",
          strategy: "AUTO",
          tweets: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      }) as any,
    getThreadByPostId: async () => ({ ok: true, value: null }) as any,
    getTweetsByThread: async () => ({ ok: true, value: [] }) as any,
    createTweet: async () => ({ ok: true, value: {} }) as any,
    updateTweet: async () => ({ ok: true, value: {} }) as any,
  };
}

function buildHandler(ctx: TestContext, provider: PublishProvider): PublishHandler {
  return new PublishHandler({
    repo: createPublishRepoFromCtx(ctx),
    providerRegistry: { x: provider },
    // PublishHandler resolves channel credentials before invoking the provider;
    // the mock provider ignores them, so a static success resolver is enough.
    credentialResolver: {
      resolve: async () => ({ ok: true, value: { accessToken: "test-token" } }),
    },
    workerMetrics: createTestWorkerMetrics(),
    logger: createSilentLogger(),
    instrumentation: createMockInstrumentation(),
    databaseInstrumentation: createMockDatabaseInstrumentation(),
  });
}

// ---------------------------------------------------------------------------
// Shared state — created once in before(), cleaned up in after()
// ---------------------------------------------------------------------------

let accountId: string;
let projectId: string;
let channelId: string;
const postIds: string[] = [];
const dedupeKeys: string[] = [];

/** Plants a live post with the given body in the suite's project and returns its id. */
async function seedPost(body: string): Promise<string> {
  const columns = await readTrioTenantColumns(prisma);
  const postId = await insertPost(prisma, columns, { projectId, accountId });
  await insertPostContent(prisma, columns, { postId, accountId, body, locale: "es" });
  return postId;
}

describe("Publish Flow", { concurrency: 1 }, () => {
  let ctx: TestContext;

  after(async () => {
    // Cleanup in FK-safe order: logs → posts → channels → projects → accounts
    for (const dk of dedupeKeys) {
      try {
        await prisma.publishLog.deleteMany({ where: { dedupeKey: dk } });
      } catch {
        /* ignore */
      }
    }
    for (const pid of postIds) {
      try {
        await prisma.publishLog.deleteMany({ where: { postId: pid } });
      } catch {
        /* ignore */
      }
      try {
        await prisma.post.delete({ where: { id: pid } });
      } catch {
        /* ignore */
      }
    }
    if (channelId) {
      try {
        await prisma.channel.delete({ where: { id: channelId } });
      } catch {
        /* ignore */
      }
    }
    if (projectId) {
      try {
        await prisma.project.delete({ where: { id: projectId } });
      } catch {
        /* ignore */
      }
    }
    if (accountId) {
      try {
        await prisma.account.delete({ where: { id: accountId } });
      } catch {
        /* ignore */
      }
    }
  }, TIMING);

  // A hook, not a test: the runner may shuffle the tests of this file, and every one of them
  // publishes into the account, project and channel created here, so the rows have to exist
  // before whichever test runs first.
  before(async () => {
    ctx = await setupTest();

    accountId = await insertAccount(prisma, { tag: "publish-flow" });
    projectId = await insertProject(prisma, { accountId, name: "publish-flow-project" });

    // Create a real Channel in the DB (PublishLog has FK to Channel).
    // Credentials are stored as an AES-256-GCM envelope (ciphertext/iv/authTag),
    // not a plaintext JSON blob — match the current Channel schema.
    const channel = await prisma.channel.create({
      data: {
        projectId,
        accountId,
        provider: "X",
        handle: `@publish-flow-${ts}`,
        credentialsCiphertext: "test-ciphertext",
        credentialsIv: "test-iv",
        credentialsAuthTag: "test-auth-tag",
      },
    });
    channelId = channel.id;
  }, TIMING);

  it(
    "reads the post to publish back from the database with its project and its text",
    TIMING,
    async () => {
      ctx = await setupTest();
      const postId = await seedPost("Read back before it is published");
      postIds.push(postId);

      const post = await ctx.repo.getPostById(postId, accountId);

      assert.ok(post.ok, `Failed to read the post: ${post.ok ? "" : post.error}`);
      assert.deepStrictEqual(
        { id: post.value.id, projectId: post.value.projectId, body: post.value.body },
        { id: postId, projectId, body: "Read back before it is published" }
      );
    }
  );

  it("answers NOT_FOUND for a post the database does not hold", TIMING, async () => {
    ctx = await setupTest();

    const post = await ctx.repo.getPostById("non-existent-post-id", accountId);

    assert.deepStrictEqual(post, { ok: false, error: "NOT_FOUND" });
  });

  it("happy path: publish single post and verify PublishLog OK", TIMING, async () => {
    ctx = await setupTest();

    const postId = await seedPost("Hello from publish flow test!");
    postIds.push(postId);

    const dedupeKey = `happy-${postId}-${ts}`;
    dedupeKeys.push(dedupeKey);

    const handler = buildHandler(ctx, createMockProvider());

    await handler.handleJob({
      payload: { postId, channelId, accountId, provider: "x" },
      dedupeKey,
    });

    // Verify PublishLog
    const logs = await prisma.publishLog.findMany({
      where: { dedupeKey },
      orderBy: { createdAt: "desc" },
    });

    const okLog = logs.find((l) => l.status === "OK");
    assert.ok(okLog, "Should have an OK PublishLog entry");
    assert.strictEqual(okLog.provider, "X");
    assert.strictEqual(okLog.channelId, channelId);
  });

  it("provider failure: verify PublishLog has ERR status", TIMING, async () => {
    ctx = await setupTest();

    const postId = await seedPost("This post will fail to publish");
    postIds.push(postId);

    const dedupeKey = `fail-${postId}-${ts}`;
    dedupeKeys.push(dedupeKey);

    // Mock provider that fails on publish
    const failingProvider: PublishProvider = {
      ...createMockProvider(),
      publish: async () => ({
        ok: false as const,
        error: { code: "RATE_LIMIT", message: "Too many requests" },
      }),
    };

    const handler = buildHandler(ctx, failingProvider);

    // handleJob writes the ERR PublishLog and then re-throws so BullMQ's retry
    // policy can take effect (see publishHandler.handleJob catch block).
    await assert.rejects(
      handler.handleJob({
        payload: { postId, channelId, accountId, provider: "x" },
        dedupeKey,
      })
    );

    const logs = await prisma.publishLog.findMany({
      where: { dedupeKey },
      orderBy: { createdAt: "desc" },
    });

    const errLog = logs.find((l) => l.status === "ERR");
    assert.ok(errLog, "Should have an ERR PublishLog entry");
    assert.strictEqual(errLog.provider, "X");
  });

  it("idempotency: skip publish when PublishLog already has OK", TIMING, async () => {
    ctx = await setupTest();

    const postId = await seedPost("Already published post");
    postIds.push(postId);

    const dedupeKey = `idem-${postId}-${ts}`;
    dedupeKeys.push(dedupeKey);

    // Pre-insert PublishLog with OK status
    await prisma.publishLog.create({
      data: {
        postId,
        provider: "X",
        channelId,
        status: "OK",
        payload: { providerPostId: "already-published" },
        dedupeKey,
      },
    });

    // Track provider.publish calls
    let publishCalled = false;
    const trackingProvider: PublishProvider = {
      ...createMockProvider(),
      publish: async (input) => {
        publishCalled = true;
        return createMockProvider().publish(input);
      },
    };

    const handler = buildHandler(ctx, trackingProvider);

    await handler.handleJob({
      payload: { postId, channelId, accountId, provider: "x" },
      dedupeKey,
    });

    assert.strictEqual(publishCalled, false, "Provider should be skipped for idempotent job");

    const logs = await prisma.publishLog.findMany({ where: { dedupeKey } });
    assert.strictEqual(logs.length, 1, "Should still have exactly 1 log entry");
  });

  it("queue round-trip: enqueue and verify queue health", TIMING, async () => {
    ctx = await setupTest();

    const health = await ctx.queue.health();
    assert.ok(health.ok, `Queue not healthy: ${health.ok ? "" : health.error}`);

    const enqueueResult = await ctx.queue.enqueue({
      id: `publish-queue-${ts}`,
      payload: {
        postId: "test-post-id",
        channelId: "test-channel-id",
        provider: "x",
      },
      dedupeKey: `queue-test-${ts}`,
    });

    assert.ok(enqueueResult.ok, `Enqueue failed: ${enqueueResult.ok ? "" : enqueueResult.error}`);
  });
});
