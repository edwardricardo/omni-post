/**
 * Infrastructure Layer - Prisma Post Repository Unit Tests
 *
 * Covers the post persistence adapter and its soft delete.
 * Tests PrismaPostRepository in isolation using a mocked PrismaClient.
 * Tier 0: No database required.
 *
 * @file PrismaPostRepository.test.ts
 * @description Tests for PrismaPostRepository
 * @layer infrastructure
 */

import { describe, it, beforeEach, beforeAll, afterAll, afterEach, vi, expect } from "vitest";
import assert from "node:assert/strict";
import { PrismaPostRepository } from "@adapters/db-prisma";
import { PostId, ProjectId, InvalidValueError } from "@core/domain/index.js";
import { ambientTenantContextProvider } from "../../../src/security/tenantContext.js";

// ── console suppression ───────────────────────────────────────────────────────

let _originalConsoleLog: typeof console.log;
beforeAll(() => {
  _originalConsoleLog = console.log;
  console.log = () => {};
});
afterAll(() => {
  console.log = _originalConsoleLog;
});

// ── helpers ───────────────────────────────────────────────────────────────────

const POST_ID = "c0000000-0000-4000-8000-000000000001";
const PROJECT_ID = "b0000000-0000-4000-8000-000000000001";
const ACCOUNT_ID = "a0000000-0000-4000-8000-000000000001";

function basePostRow() {
  return {
    id: POST_ID,
    projectId: PROJECT_ID,
    status: "DRAFT",
    scheduledAt: null as Date | null,
    publishedAt: null as Date | null,
    deletedAt: null as Date | null,
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    contents: [
      {
        id: "d0000000-0000-4000-8000-000000000001",
        postId: POST_ID,
        locale: "en",
        title: "Test Post Title",
        summary: null as string | null,
        body: "Hello world content",
        tags: ["tag1", "tag2"],
        revision: 1,
        createdAt: new Date("2026-01-01"),
        updatedAt: new Date("2026-01-01"),
      },
    ],
    media: [] as {
      id: string;
      postId: string;
      type: "image" | "video" | "gif";
      url: string;
      width: number | null;
      height: number | null;
      durationMs: number | null;
      alt: string | null;
      hash: string | null;
    }[],
  };
}

function makeTransactionMockClient() {
  return {
    // The create path reads the target project INSIDE the transaction to derive
    // the tenant it will write onto the post and its children. A double that
    // answered null here would abort every create with "Project not found".
    project: {
      findFirst: vi.fn(async () => ({ accountId: ACCOUNT_ID })),
    },
    post: {
      create: vi.fn(async () => ({})),
      update: vi.fn(async () => ({ accountId: ACCOUNT_ID })),
      delete: vi.fn(async () => ({})),
    },
    postContent: {
      create: vi.fn(async () => ({})),
      upsert: vi.fn(async () => ({})),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    postMedia: {
      findMany: vi.fn(async () => [] as { id: string }[]),
      createMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
      upsert: vi.fn(async () => ({})),
    },
    publishLog: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    analytics: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    tweet: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    thread: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    // The seam binds `app.account_id` as the transaction's first statement whenever
    // the resolved scope is defined, and it issues that through `$executeRaw`.
    $executeRaw: vi.fn(async () => 1),
  };
}

function makeMockPrisma() {
  const txClient = makeTransactionMockClient();

  return {
    _txClient: txClient,
    post: {
      findFirst: vi.fn(async () => basePostRow()),
      findMany: vi.fn(async () => [basePostRow()]),
      create: vi.fn(async () => basePostRow()),
      update: vi.fn(async () => basePostRow()),
      delete: vi.fn(async () => basePostRow()),
      count: vi.fn(async () => 1),
      updateMany: vi.fn(async () => ({ count: 1 })),
    },
    postContent: {
      create: vi.fn(async () => ({})),
      upsert: vi.fn(async () => ({})),
    },
    postMedia: {
      findMany: vi.fn(async () => [] as { id: string }[]),
      createMany: vi.fn(async () => ({ count: 0 })),
      deleteMany: vi.fn(async () => ({ count: 0 })),
    },
    publishLog: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    analytics: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    tweet: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    thread: { deleteMany: vi.fn(async () => ({ count: 0 })) },
    // $transaction executes the callback immediately with the txClient
    $transaction: vi.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
  };
}

/**
 * Every call the model delegates of a client double received, in the order the calls were made,
 * each as `[<model>.<method>, <arguments>]`. A top-level function of the client, such as
 * `$transaction` or `$executeRaw`, is not a model delegate and is asserted on its own.
 */
function modelCallsInOrder(client: object): Array<[string, unknown[]]> {
  const calls: Array<{ order: number; call: [string, unknown[]] }> = [];
  for (const [model, delegate] of Object.entries(client)) {
    if (typeof delegate !== "object" || delegate === null) continue;
    for (const [method, fn] of Object.entries(delegate)) {
      if (!vi.isMockFunction(fn)) continue;
      fn.mock.invocationCallOrder.forEach((order, index) => {
        calls.push({ order, call: [`${model}.${method}`, fn.mock.calls[index] ?? []] });
      });
    }
  }
  return calls.sort((a, b) => a.order - b.order).map(({ call }) => call);
}

/** The model calls of the injected client, the transaction double left out. */
function injectedClientCalls(
  prisma: ReturnType<typeof makeMockPrisma>
): Array<[string, unknown[]]> {
  const { _txClient: _transactionClient, ...injected } = prisma;
  return modelCallsInOrder(injected);
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe("PrismaPostRepository", () => {
  let prisma: ReturnType<typeof makeMockPrisma>;
  let repo: PrismaPostRepository;

  beforeEach(() => {
    prisma = makeMockPrisma();
    repo = new PrismaPostRepository(prisma as never, undefined, ambientTenantContextProvider);
  });

  // ── findById ────────────────────────────────────────────────────────────────

  describe("findById", () => {
    it("returns ok(PostAggregate) when row exists", async () => {
      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.findById(id);

      expect(result.ok).toBeTruthy();
      expect(result.value.id.value).toBe(POST_ID);
      expect(result.value.projectId.value).toBe(PROJECT_ID);
      expect(result.value.content.body).toBe("Hello world content");
      expect(result.value.status.value).toBe("DRAFT");
      expect(prisma.post.findFirst.mock.calls.length).toBe(1);
    });

    it("queries with deletedAt: null to exclude soft-deleted posts", async () => {
      const id = PostId.fromStringUnsafe(POST_ID);
      await repo.findById(id);

      const callRecord = prisma.post.findFirst.mock.calls[0];
      const args = callRecord?.[0] as { where: { deletedAt: unknown } } | undefined;
      expect(args?.where.deletedAt).toEqual(null);
    });

    it("returns err(EntityNotFoundError) when row is null", async () => {
      prisma.post.findFirst.mockImplementation(async () => null);
      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.findById(id);

      expect(result.ok).toBeFalsy();
      expect(result.error.message).toMatch(/Post/);
    });

    it("maps media attachments when present", async () => {
      const rowWithMedia = {
        ...basePostRow(),
        media: [
          {
            id: "e0000000-0000-4000-8000-000000000001",
            postId: POST_ID,
            type: "image" as const,
            url: "https://example.com/image.jpg",
            width: 1080,
            height: 1080,
            durationMs: null,
            alt: "An image",
            hash: null,
          },
        ],
      };
      prisma.post.findFirst.mockImplementation(async () => rowWithMedia);

      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.findById(id);

      expect(result.ok).toBeTruthy();
      expect(result.value.media.length).toBe(1);
      expect(result.value.media[0]?.type).toBe("image");
      expect(result.value.media[0]?.url).toBe("https://example.com/image.jpg");
    });

    it("maps scheduled post with scheduledAt", async () => {
      const futureDate = new Date(Date.now() + 3600_000);
      const scheduledRow = {
        ...basePostRow(),
        status: "SCHEDULED",
        scheduledAt: futureDate,
      };
      prisma.post.findFirst.mockImplementation(async () => scheduledRow);

      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.findById(id);

      expect(result.ok).toBeTruthy();
      expect(result.value.status.value).toBe("SCHEDULED");
      expect(result.value.scheduledAt !== undefined).toBeTruthy();
    });
  });

  describe("findById — the stored content locale", () => {
    it("reads a post whose content is in es with that locale", async () => {
      const row = basePostRow();
      prisma.post.findFirst.mockImplementation(async () => ({
        ...row,
        contents: [{ ...row.contents[0]!, locale: "es" }],
      }));

      const result = await repo.findById(PostId.fromStringUnsafe(POST_ID));

      assert.ok(result.ok);
      expect(result.value.content.locale).toBe("es");
    });

    it("fails the read with InvalidValueError naming the content row when its locale is fr", async () => {
      const row = basePostRow();
      prisma.post.findFirst.mockImplementation(async () => ({
        ...row,
        contents: [{ ...row.contents[0]!, locale: "fr" }],
      }));

      const read = repo.findById(PostId.fromStringUnsafe(POST_ID));

      await expect(read).rejects.toBeInstanceOf(InvalidValueError);
      await expect(read).rejects.toMatchObject({
        field: "locale",
        value: "fr",
        message:
          'PostContent d0000000-0000-4000-8000-000000000001 holds locale "fr", which is not a content locale (en, es)',
      });
    });
  });

  // ── exists ──────────────────────────────────────────────────────────────────

  describe("exists", () => {
    it("returns true when count > 0", async () => {
      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.exists(id);
      expect(result).toBe(true);
    });

    it("returns false when count is 0", async () => {
      prisma.post.count.mockImplementation(async () => 0);
      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.exists(id);
      expect(result).toBe(false);
    });

    it("counts only non-deleted posts (deletedAt: null)", async () => {
      const id = PostId.fromStringUnsafe(POST_ID);
      await repo.exists(id);

      const callRecord = prisma.post.count.mock.calls[0];
      const args = callRecord?.[0] as { where: { deletedAt: unknown } } | undefined;
      expect(args?.where.deletedAt).toEqual(null);
    });
  });

  // ── findOwnerAccountId ──────────────────────────────────────────────────────

  describe("findOwnerAccountId", () => {
    it("returns the owning accountId when the project relation resolves", async () => {
      prisma.post.findFirst.mockImplementation(
        async () => ({ project: { accountId: ACCOUNT_ID } }) as never
      );
      const result = await repo.findOwnerAccountId(PostId.fromStringUnsafe(POST_ID));

      expect(result?.value).toBe(ACCOUNT_ID);
    });

    it("returns null when the post row does not exist", async () => {
      prisma.post.findFirst.mockImplementation(async () => null as never);
      const result = await repo.findOwnerAccountId(PostId.fromStringUnsafe(POST_ID));

      expect(result).toBeNull();
    });

    it("returns null when the post is visible but its project relation is not", async () => {
      // The join CAN come back without its parent. Row security covers `Project` and does not
      // cover `Post`, so a caller whose scope excludes the project sees the post row and a
      // `project` of null — measured directly against PostgreSQL as `omnipost_app` with no
      // scope bound. Dereferencing it turns an authorization outcome into a TypeError that the
      // route reports as a 500, which tells the caller nothing and tells an attacker that the
      // id exists.
      prisma.post.findFirst.mockImplementation(async () => ({ project: null }) as never);
      const result = await repo.findOwnerAccountId(PostId.fromStringUnsafe(POST_ID));

      expect(result).toBeNull();
    });
  });

  // ── delete (soft) ───────────────────────────────────────────────────────────

  describe("delete (soft delete)", () => {
    it("calls post.update with deletedAt and returns ok when post exists", async () => {
      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.delete(id);

      expect(result.ok).toBeTruthy();
      // Soft delete: update, NOT hard delete
      expect(prisma.post.update.mock.calls.length).toBe(1);
      expect(prisma.post.delete.mock.calls.length).toBe(0);

      const callRecord = prisma.post.update.mock.calls[0];
      const args = callRecord?.[0] as { data: { deletedAt: unknown } } | undefined;
      expect(args?.data.deletedAt instanceof Date).toBeTruthy();
    });

    it("returns err(EntityNotFoundError) when post does not exist", async () => {
      prisma.post.count.mockImplementation(async () => 0);
      const id = PostId.fromStringUnsafe(POST_ID);
      const result = await repo.delete(id);

      expect(result.ok).toBeFalsy();
      expect(result.error.message).toMatch(/Post/);
      expect(prisma.post.update.mock.calls.length).toBe(0);
    });
  });

  // ── save (create path) ──────────────────────────────────────────────────────

  describe("save — new aggregate (create path)", () => {
    it("calls $transaction and creates post + content when post does not exist", async () => {
      // exists() returns false → create path
      prisma.post.count.mockImplementation(async () => 0);

      const postResult = await import("@core/domain/index.js").then((m) =>
        m.PostAggregate.create({
          projectId: ProjectId.fromStringUnsafe(PROJECT_ID),
          body: "New post content",
        })
      );
      assert.ok(postResult.ok);

      const saveResult = await repo.save(postResult.value);

      expect(saveResult.ok).toBeTruthy();
      expect(prisma.$transaction.mock.calls.length).toBe(1);

      const tx = prisma._txClient;
      expect(tx.post.create.mock.calls.length).toBe(1);
      expect(tx.postContent.create.mock.calls.length).toBe(1);

      // The tenant written onto both rows is the one READ from the project, not
      // anything the caller supplied — the aggregate carries no account at all.
      const postArgs = tx.post.create.mock.calls[0]?.[0] as { data: { accountId?: string } };
      const contentArgs = tx.postContent.create.mock.calls[0]?.[0] as {
        data: { accountId?: string };
      };
      expect(postArgs?.data?.accountId).toBe(ACCOUNT_ID);
      expect(contentArgs?.data?.accountId).toBe(ACCOUNT_ID);
    });

    it("binds the scope the INJECTED provider reports as the transaction's first statement", async () => {
      // exists() returns false → the standalone create path, which opens its own
      // GUC-bound transaction because no unit of work is active.
      prisma.post.count.mockImplementation(async () => 0);
      const injectedProvider = {
        getTenantContext: () => ({ accountId: "acc-injected" }),
        getSystemContext: () => undefined,
      };
      const injectedRepo = new PrismaPostRepository(prisma as never, undefined, injectedProvider);

      const postResult = await import("@core/domain/index.js").then((m) =>
        m.PostAggregate.create({
          projectId: ProjectId.fromStringUnsafe(PROJECT_ID),
          body: "New post content",
        })
      );
      assert.ok(postResult.ok);

      const saveResult = await injectedRepo.save(postResult.value);

      expect(saveResult.ok).toBeTruthy();
      const tx = prisma._txClient;
      const gucCall = tx.$executeRaw.mock.calls[0] as unknown as
        [TemplateStringsArray, string] | undefined;
      expect(gucCall?.[1]).toBe("acc-injected");
    });

    it("returns err when $transaction throws during create", async () => {
      prisma.post.count.mockImplementation(async () => 0);
      prisma.$transaction.mockImplementation(async () => {
        throw new Error("DB write failed");
      });

      const postResult = await import("@core/domain/index.js").then((m) =>
        m.PostAggregate.create({
          projectId: ProjectId.fromStringUnsafe(PROJECT_ID),
          body: "Content",
        })
      );
      assert.ok(postResult.ok);

      const saveResult = await repo.save(postResult.value);

      expect(saveResult.ok).toBeFalsy();
      expect(saveResult.error.message).toMatch(/DB write failed/);
    });
  });

  // ── save (update path) ──────────────────────────────────────────────────────

  describe("save — existing aggregate (update path)", () => {
    it("calls $transaction and upserts content when post exists", async () => {
      // exists() returns true → update path
      prisma.post.count.mockImplementation(async () => 1);

      const findResult = await repo.findById(PostId.fromStringUnsafe(POST_ID));
      expect(findResult.ok).toBeTruthy();

      const saveResult = await repo.save(findResult.value);

      expect(saveResult.ok).toBeTruthy();
      expect(prisma.$transaction.mock.calls.length).toBe(1);

      const tx = prisma._txClient;
      expect(tx.post.update.mock.calls.length).toBe(1);
      expect(tx.postContent.upsert.mock.calls.length).toBe(1);
    });

    it("returns err when $transaction throws during update", async () => {
      prisma.post.count.mockImplementation(async () => 1);
      prisma.$transaction.mockImplementation(async () => {
        throw new Error("Constraint violation");
      });

      const findResult = await repo.findById(PostId.fromStringUnsafe(POST_ID));
      expect(findResult.ok).toBeTruthy();

      const saveResult = await repo.save(findResult.value);

      expect(saveResult.ok).toBeFalsy();
      expect(saveResult.error.message).toMatch(/Constraint violation/);
    });
  });

  // ── the Prisma calls of one post ────────────────────────────────────────────

  describe("the Prisma calls of one post", () => {
    const WITH_CONTENTS_AND_MEDIA = { contents: true, media: true };

    afterEach(() => {
      vi.useRealTimers();
    });

    it("reads a post by id with its contents and media and nothing else", async () => {
      await repo.findById(PostId.fromStringUnsafe(POST_ID));

      expect(injectedClientCalls(prisma)).toEqual([
        [
          "post.findFirst",
          [{ where: { id: POST_ID, deletedAt: null }, include: WITH_CONTENTS_AND_MEDIA }],
        ],
      ]);
    });
  });
});
