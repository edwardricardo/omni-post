/**
 * @file subRepos.di.test.ts
 * @description RED→GREEN DI contract tests for sub-repo client threading.
 *              Verifies that each sub-repo factory uses the INJECTED PrismaClient
 *              (passed via createPrismaRepoAdapter options.prisma), not the global
 *              singleton from @infra/prisma.
 *              Tier 0: no DB, no Redis — pure mock.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import type { PrismaClient } from "@infra/prisma";
import {
  createPostRepository,
  createChannelRepository,
  createPublishLogRepository,
  createThreadRepository,
} from "../src/index.js";

/**
 * Build a minimal PrismaClient stub with spied model accessors.
 * Every model method that the sub-repos call is tracked.
 */
function makeTrackedMockClient() {
  const postFindUnique = vi.fn().mockResolvedValue(null);

  const channelFindMany = vi.fn().mockResolvedValue([]);
  const transactionExecuteRaw = vi.fn().mockResolvedValue(1);

  // Every repo that runs inside `$transaction` sees the SAME fake transaction
  // client, so the tracked spies keep working through the transactional path.
  // `$executeRaw` is what `setTenantGuc` binds the RLS GUC with, and each model
  // routes back to its tracked spy so the "uses INJECTED client" assertions
  // still observe the real call.
  const runTransaction = vi.fn().mockImplementation(async (fn: (tx: unknown) => unknown) => {
    const fakeTx = {
      $executeRaw: transactionExecuteRaw,
      channel: { findMany: channelFindMany },
      post: { findUnique: postFindUnique },
    };
    return fn(fakeTx);
  });

  const publishLogUpsert = vi.fn().mockResolvedValue({
    id: "pl-1",
    postId: "post-1",
    provider: "TWITTER",
    channelId: "ch-1",
    status: "QUEUED",
    payload: {},
    dedupeKey: "dk-1",
    createdAt: new Date(),
  });
  const publishLogFindUnique = vi.fn().mockResolvedValue(null);

  const threadFindUnique = vi.fn().mockResolvedValue(null);
  const threadCreate = vi.fn().mockResolvedValue({
    id: "thr-1",
    postId: "post-1",
    strategy: "THREAD",
    tweets: [],
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const tweetFindUnique = vi.fn().mockResolvedValue(null);
  const tweetCreate = vi.fn().mockResolvedValue({
    id: "tw-1",
    threadId: "thr-1",
    sequenceNumber: 1,
    content: "hi",
    media: null,
    tweetId: null,
    parentTweetId: null,
    status: "PENDING",
    publishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const tweetUpdate = vi.fn().mockResolvedValue({
    id: "tw-1",
    threadId: "thr-1",
    sequenceNumber: 1,
    content: "hi",
    media: null,
    tweetId: null,
    parentTweetId: null,
    status: "PUBLISHED",
    publishedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  const tweetFindMany = vi.fn().mockResolvedValue([]);

  const client = {
    $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]),
    $disconnect: vi.fn().mockResolvedValue(undefined),
    $transaction: runTransaction,
    post: {
      findUnique: postFindUnique,
    },
    channel: { findMany: channelFindMany },
    publishLog: {
      upsert: publishLogUpsert,
      findUnique: publishLogFindUnique,
    },
    thread: {
      findUnique: threadFindUnique,
      create: threadCreate,
    },
    tweet: {
      findUnique: tweetFindUnique,
      create: tweetCreate,
      update: tweetUpdate,
      findMany: tweetFindMany,
    },
  } as unknown as PrismaClient;

  return {
    client,
    spies: {
      postFindUnique,
      runTransaction,
      transactionExecuteRaw,
      channelFindMany,
      publishLogUpsert,
      publishLogFindUnique,
      threadFindUnique,
      threadCreate,
      tweetFindUnique,
      tweetCreate,
      tweetUpdate,
      tweetFindMany,
    },
  };
}

describe("sub-repo DI contract — injected client threading", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("PostRepository", () => {
    it("getPostById — uses INJECTED client, not global", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createPostRepository(client);
      await repo.getPostById("post-1", "acc-1");
      expect(spies.postFindUnique).toHaveBeenCalledTimes(1);
    });
  });

  describe("ChannelRepository", () => {
    it("getChannelsByIds — uses INJECTED client, not global", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createChannelRepository({}, client);

      const result = await repo.getChannelsByIds(["ch-1"], "acc-1");

      assert.ok(result.ok, "getChannelsByIds should succeed");
      expect(spies.runTransaction).toHaveBeenCalledTimes(1);
      expect(spies.transactionExecuteRaw).toHaveBeenCalledTimes(1);
      expect(spies.channelFindMany).toHaveBeenCalledTimes(1);
      // The lookup MUST carry the caller's tenant predicate — this is the
      // worker-side isolation layer, so the DI test locks it too.
      expect(spies.channelFindMany).toHaveBeenCalledWith({
        where: { id: { in: ["ch-1"] }, accountId: "acc-1" },
      });
    });

    it("getChannelsByIds — rejects a blank tenant scope without querying", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createChannelRepository({}, client);

      // Prisma DROPS an `undefined` from a `where`, so an unvalidated
      // `accountId` would widen the query to EVERY tenant and decrypt them.
      // BullMQ payloads are unvalidated JSON, so the guard must be at runtime.
      const blank = await repo.getChannelsByIds(["ch-1"], "");
      const missing = await repo.getChannelsByIds(["ch-1"], undefined as unknown as string);

      assert.ok(!blank.ok, "an empty accountId must not reach the database");
      assert.strictEqual(blank.error.code, "CREDENTIALS_LOOKUP_SCOPE_MISSING");
      assert.ok(!missing.ok, "a missing accountId must not reach the database");
      assert.strictEqual(missing.error.code, "CREDENTIALS_LOOKUP_SCOPE_MISSING");
      expect(spies.channelFindMany).not.toHaveBeenCalled();
      expect(spies.runTransaction).not.toHaveBeenCalled();
    });

    it("getChannelsByIds — rejects a tenant scope of blanks only without querying", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createChannelRepository({}, client);

      const result = await repo.getChannelsByIds(["ch-1"], "   ");

      assert.ok(!result.ok, "a tenant of blanks only must not reach the database");
      assert.strictEqual(result.error.code, "CREDENTIALS_LOOKUP_SCOPE_MISSING");
      expect(spies.runTransaction).not.toHaveBeenCalled();
      expect(spies.transactionExecuteRaw).not.toHaveBeenCalled();
      expect(spies.channelFindMany).not.toHaveBeenCalled();
    });
  });

  describe("PublishLogRepository", () => {
    it("logPublish — uses INJECTED client, not global", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createPublishLogRepository(client);
      await repo.logPublish({
        postId: "post-1",
        provider: "x",
        channelId: "ch-1",
        status: "QUEUED",
        payload: {},
        dedupeKey: "dk-1",
      });
      expect(spies.publishLogUpsert).toHaveBeenCalledTimes(1);
    });

    it("getLogByDedupeKey — uses INJECTED client, not global", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createPublishLogRepository(client);
      await repo.getLogByDedupeKey("dk-1");
      expect(spies.publishLogFindUnique).toHaveBeenCalledTimes(1);
    });
  });

  describe("ThreadRepository", () => {
    it("createThread — creates the thread once the post is found under the caller's tenant", async () => {
      const { client, spies } = makeTrackedMockClient();
      spies.postFindUnique.mockResolvedValueOnce({ id: "post-1" });
      const repo = createThreadRepository(client);

      const result = await repo.createThread({ postId: "post-1", strategy: "AUTO" }, "acc-1");

      assert.ok(result.ok, "createThread should succeed for a post of the tenant");
      expect(spies.transactionExecuteRaw.mock.calls[0]?.[1]).toBe("acc-1");
      expect(spies.postFindUnique).toHaveBeenCalledWith({
        where: { id: "post-1", accountId: "acc-1" },
        select: { id: true },
      });
      expect(spies.threadCreate).toHaveBeenCalledTimes(1);
    });

    it("createThread — answers POST_NOT_FOUND and writes nothing when the tenant holds no such post", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createThreadRepository(client);

      const result = await repo.createThread({ postId: "post-1", strategy: "AUTO" }, "acc-2");

      assert.deepStrictEqual(result, { ok: false, error: "POST_NOT_FOUND" });
      expect(spies.threadCreate).not.toHaveBeenCalled();
    });

    it("createThread — answers POST_NOT_FOUND without querying when it is given no tenant", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createThreadRepository(client);

      const blank = await repo.createThread({ postId: "post-1", strategy: "AUTO" }, "  ");
      const missing = await repo.createThread(
        { postId: "post-1", strategy: "AUTO" },
        undefined as unknown as string
      );

      assert.deepStrictEqual(blank, { ok: false, error: "POST_NOT_FOUND" });
      assert.deepStrictEqual(missing, { ok: false, error: "POST_NOT_FOUND" });
      expect(spies.postFindUnique).not.toHaveBeenCalled();
      expect(spies.threadCreate).not.toHaveBeenCalled();
    });

    it("getThreadByPostId — uses INJECTED client, not global", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createThreadRepository(client);
      await repo.getThreadByPostId("post-1");
      expect(spies.threadFindUnique).toHaveBeenCalledTimes(1);
    });

    it("getTweetsByThread — uses INJECTED client, not global", async () => {
      const { client, spies } = makeTrackedMockClient();
      const repo = createThreadRepository(client);
      await repo.getTweetsByThread("thr-1");
      expect(spies.tweetFindMany).toHaveBeenCalledTimes(1);
    });
  });
});
