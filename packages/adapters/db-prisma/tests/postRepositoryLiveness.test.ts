/**
 * @file postRepositoryLiveness.test.ts
 * @description Liveness-chain classification tests for PostRepository.getPostById:
 *              a soft-deleted post, project, or account must surface as the
 *              distinct "SOFT_DELETED" error (the publish worker's terminal
 *              no-op signal), never as a publishable ok(post) and never
 *              collapsed into "NOT_FOUND" (which BullMQ retries).
 *              Tier 0: no DB — mocked PrismaClient with rows shaped exactly as
 *              Postgres returns them for the repository's own query.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import type { PrismaClient } from "@infra/prisma";
import { createPostRepository } from "../src/index.js";

const NOW = new Date("2026-09-01T12:00:00Z");
const DELETED_AT = new Date("2026-09-02T00:00:00Z");

/**
 * A post row as Prisma returns it for getPostById's own query: scalars plus the included
 * contents/media. The parent chain is not part of this row: it is a second read of the same
 * tenant-bound transaction.
 */
function postRow(overrides?: Record<string, unknown>) {
  return {
    id: "post-1",
    projectId: "proj-1",
    status: "SCHEDULED",
    scheduledAt: null,
    publishedAt: null,
    archivedAt: null,
    deletedAt: null as Date | null,
    createdAt: NOW,
    updatedAt: NOW,
    contents: [
      {
        id: "pc-1",
        postId: "post-1",
        locale: "en",
        title: null,
        summary: null,
        body: "post body",
        tags: [],
        revision: 1,
        createdAt: NOW,
        updatedAt: NOW,
      },
    ],
    media: [],
    ...overrides,
  };
}

/** The parent chain as the second read returns it. */
function parentRow(overrides?: { deletedAt?: Date | null; accountDeletedAt?: Date | null }) {
  return {
    deletedAt: overrides?.deletedAt ?? null,
    account: { deletedAt: overrides?.accountDeletedAt ?? null },
  };
}

const TENANT = "acc-1";

interface MockPrisma {
  post: { findUnique: ReturnType<typeof vi.fn> };
  project: { findUnique: ReturnType<typeof vi.fn> };
  $transaction: ReturnType<typeof vi.fn>;
  $executeRaw: ReturnType<typeof vi.fn>;
  boundScopes: string[];
}

/**
 * Models the one transaction both reads run in. `$executeRaw` records the scope the seam binds,
 * and the order of the statements is kept, so the suite can assert that the tenant is bound
 * before the first read. A read outside the transaction is refused, as row security would.
 */
function makeMockPrisma(
  row: ReturnType<typeof postRow> | null,
  parent: ReturnType<typeof parentRow> | null = parentRow()
) {
  const boundScopes: string[] = [];
  const tx = {
    post: {
      findUnique: vi.fn(async () => {
        if (boundScopes.length === 0) throw new Error("the post is read before a tenant is bound");
        return row;
      }),
    },
    project: { findUnique: vi.fn(async () => parent) },
    $executeRaw: vi.fn(async (_strings: unknown, scope: string) => {
      boundScopes.push(scope);
      return 1;
    }),
  };
  const mock: MockPrisma = {
    post: tx.post,
    project: tx.project,
    $executeRaw: tx.$executeRaw,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
    boundScopes,
  };
  return mock as unknown as PrismaClient & MockPrisma;
}

describe("PostRepository.getPostById — deletion liveness chain", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns ok(post) when post, project, and account are all live", async () => {
    const prisma = makeMockPrisma(postRow());
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("post-1", TENANT);

    assert.ok(result.ok, `Expected ok, got: ${!result.ok ? result.error : ""}`);
    assert.strictEqual(result.value.id, "post-1");
  });

  it("returns SOFT_DELETED when the post itself is soft-deleted", async () => {
    const prisma = makeMockPrisma(postRow({ deletedAt: DELETED_AT }));
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("post-1", TENANT);

    assert.ok(!result.ok, "a soft-deleted post must not be publishable");
    assert.strictEqual(result.error, "SOFT_DELETED");
  });

  it("returns SOFT_DELETED when the parent PROJECT is soft-deleted (post row still live)", async () => {
    const prisma = makeMockPrisma(postRow(), parentRow({ deletedAt: DELETED_AT }));
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("post-1", TENANT);

    assert.ok(!result.ok, "a deleted project's post must not be publishable");
    assert.strictEqual(result.error, "SOFT_DELETED");
  });

  it("returns SOFT_DELETED when the parent ACCOUNT is soft-deleted (post + project live)", async () => {
    const prisma = makeMockPrisma(postRow(), parentRow({ accountDeletedAt: DELETED_AT }));
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("post-1", TENANT);

    assert.ok(!result.ok, "a deleted account's post must not be publishable");
    assert.strictEqual(result.error, "SOFT_DELETED");
  });

  it("keeps NOT_FOUND for a missing row — SOFT_DELETED is never conflated with absence", async () => {
    const prisma = makeMockPrisma(null);
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("missing", TENANT);

    assert.ok(!result.ok);
    assert.strictEqual(result.error, "NOT_FOUND");
  });

  it("treats a parent it cannot resolve as a dead chain rather than a publishable post", async () => {
    const prisma = makeMockPrisma(postRow(), null);
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("post-1", TENANT);

    assert.ok(!result.ok, "a post whose parent cannot be resolved must not be publishable");
    assert.strictEqual(result.error, "SOFT_DELETED");
  });

  it("requests the parent chain's liveness columns, and only those", async () => {
    // The mock answers regardless of the query, so this assertion is what ties the fixture to
    // the real projection: if the select is ever widened or dropped, this test reds even though
    // the classification above would keep seeing fixture data a real row no longer carries.
    const prisma = makeMockPrisma(postRow());
    const repo = createPostRepository(prisma);

    await repo.getPostById("post-1", TENANT);

    expect(prisma.project.findUnique).toHaveBeenCalledTimes(1);
    const call = prisma.project.findUnique.mock.calls[0]?.[0] as {
      where?: { id?: string };
      select?: Record<string, unknown>;
    };
    assert.deepStrictEqual(call?.where, { id: "proj-1", accountId: TENANT });
    assert.deepStrictEqual(call?.select, {
      deletedAt: true,
      account: { select: { deletedAt: true } },
    });
  });

  it("reads the post in one transaction bound to the caller's tenant, naming that tenant", async () => {
    // The binding is what the tenant policies read, and the predicate is what holds for a role
    // that bypasses them: each is asserted, because either one alone would hide the other's loss.
    const prisma = makeMockPrisma(postRow());
    const repo = createPostRepository(prisma);

    await repo.getPostById("post-1", TENANT);

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    assert.deepStrictEqual(prisma.boundScopes, [TENANT]);
    const read = prisma.post.findUnique.mock.calls[0]?.[0] as { where?: unknown };
    assert.deepStrictEqual(read?.where, { id: "post-1", accountId: TENANT });
  });

  it.each([
    ["an empty tenant", ""],
    ["a tenant of blanks only", "   "],
    ["a tenant that is absent", undefined as unknown as string],
  ])("answers NOT_FOUND and queries nothing when it is given %s", async (_case, accountId) => {
    // Prisma drops an `undefined` from a `where`: without the check the read would span tenants.
    const prisma = makeMockPrisma(postRow());
    const repo = createPostRepository(prisma);

    const result = await repo.getPostById("post-1", accountId);

    assert.deepStrictEqual(result, { ok: false, error: "NOT_FOUND" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.post.findUnique).not.toHaveBeenCalled();
  });
});
