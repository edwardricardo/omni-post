/**
 * @file listeningRoutes.test.ts
 * @description Unit tests for the brand-listening routes. Uses a real Fastify
 *   instance with a fake DI container (returning stub query use cases) and a
 *   mocked customer-auth middleware, exercising auth, validation, and the
 *   success envelope via app.inject. The shape of a mention item is pinned on a
 *   second instance that wires the real feed query and read model over a mocked
 *   Prisma client, because the read model's mapping decides that shape.
 * @layer infrastructure
 */

import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { ok } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import type { MentionDTO } from "@core/domain/repositories/MentionQueryRepository.js";
import { ListMentionsQuery } from "@core/listening/ListMentionsQuery.js";
import { PrismaMentionQueryRepository } from "../../../src/infrastructure/repositories/PrismaMentionQueryRepository.js";

vi.mock("../../../src/auth/customerAuthMiddleware.js", async () => {
  const { createCustomerAuthMock } = await import("../helpers/mockAuthMiddleware.js");
  return createCustomerAuthMock();
});

const Fastify = (await import("fastify")).default;
const { listeningRoutes } = await import("../../../src/listening/listeningRoutes.js");
const { TOKENS } = await import("../../../src/infrastructure/container/types.js");

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

const sovDto = {
  projectId: PROJECT_ID,
  since: new Date("2026-04-01T00:00:00Z"),
  until: new Date("2026-05-01T00:00:00Z"),
  brandCount: 8,
  marketCount: 4,
  totalCount: 12,
  sov: 2,
  byProvider: [],
  bySentiment: { positive: 0, neutral: 0, negative: 0, unscored: 12 },
};

const getShareOfVoiceQuery = { execute: vi.fn().mockResolvedValue(ok(sovDto)) };
const listMentionsQuery = {
  execute: vi.fn().mockResolvedValue(ok({ items: [], nextCursor: null, hasMore: false })),
};

function fakeToken(accountId: string): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: "cust-1",
      accountId,
      roleName: "OWNER",
      permissions: [],
      type: "customer",
    })
  ).toString("base64url");
  return `${header}.${payload}.sig`;
}

let app: import("fastify").FastifyInstance;

beforeAll(async () => {
  app = Fastify({ logger: false });
  const container = {
    resolve: (token: symbol) => {
      if (token === TOKENS.GetShareOfVoiceQuery) return getShareOfVoiceQuery;
      if (token === TOKENS.ListMentionsQuery) return listMentionsQuery;
      throw new Error(`unexpected token: ${String(token)}`);
    },
  };
  app.decorate("container", container);
  await app.register(listeningRoutes);
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

describe("listeningRoutes", () => {
  it("rejects an unauthenticated share-of-voice request with 401", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/listening/share-of-voice?projectId=${PROJECT_ID}`,
    });
    assert.strictEqual(res.statusCode, 401);
  });

  it("returns Share of Voice for an authenticated request", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/listening/share-of-voice?projectId=${PROJECT_ID}`,
      headers: { authorization: `Bearer ${fakeToken("acc-1")}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = res.json() as { ok: boolean; data: { sov: number; brandCount: number } };
    assert.strictEqual(body.ok, true);
    assert.strictEqual(body.data.sov, 2);
    assert.strictEqual(body.data.brandCount, 8);

    expect(getShareOfVoiceQuery.execute).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "acc-1", projectId: PROJECT_ID })
    );
  });

  it("returns 400 when projectId is missing", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/listening/share-of-voice`,
      headers: { authorization: `Bearer ${fakeToken("acc-1")}` },
    });
    assert.strictEqual(res.statusCode, 400);
  });

  it("returns the mention feed for an authenticated request", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/listening/mentions?projectId=${PROJECT_ID}&kind=BRAND`,
      headers: { authorization: `Bearer ${fakeToken("acc-1")}` },
    });

    assert.strictEqual(res.statusCode, 200);
    const body = res.json() as { ok: boolean; data: { items: unknown[] } };
    assert.strictEqual(body.ok, true);
    assert.deepStrictEqual(body.data.items, []);
    expect(listMentionsQuery.execute).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "acc-1", projectId: PROJECT_ID, kind: "BRAND" })
    );
  });

  it("returns 400 for an invalid kind filter", async () => {
    const res = await app.inject({
      method: "GET",
      url: `/listening/mentions?projectId=${PROJECT_ID}&kind=BOGUS`,
      headers: { authorization: `Bearer ${fakeToken("acc-1")}` },
    });
    assert.strictEqual(res.statusCode, 400);
  });
});

/** One stored mention row as the mocked Prisma client returns it, with the tracked term joined. */
function makeMentionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "m-1",
    accountId: "acc-1",
    projectId: PROJECT_ID,
    provider: "X",
    externalId: "ext-1",
    trackedTermId: "t-1",
    authorName: "Fan",
    authorHandle: "fan",
    authorAvatarUrl: null,
    authorProviderId: "u-1",
    url: "https://x.com/i/web/status/ext-1",
    body: "loving acme",
    lang: "en",
    mediaUrls: [],
    sentimentScore: 0.8,
    sentimentLabel: "POSITIVE",
    providerCreatedAt: new Date("2026-04-10T00:00:00Z"),
    ingestedAt: new Date("2026-04-10T01:00:00Z"),
    createdAt: new Date("2026-04-10T01:05:00Z"),
    updatedAt: new Date("2026-04-10T01:10:00Z"),
    trackedTerm: { kind: "BRAND" },
    ...overrides,
  };
}

describe("listeningRoutes over the mention read model", () => {
  const findMany = vi.fn();
  let feedApp: import("fastify").FastifyInstance;

  beforeAll(async () => {
    const prisma = { mention: { findMany } } as unknown as PrismaClient;
    const feedQuery = new ListMentionsQuery(new PrismaMentionQueryRepository(prisma));
    feedApp = Fastify({ logger: false });
    feedApp.decorate("container", {
      resolve: (token: symbol) => {
        if (token === TOKENS.GetShareOfVoiceQuery) return getShareOfVoiceQuery;
        if (token === TOKENS.ListMentionsQuery) return feedQuery;
        throw new Error(`unexpected token: ${String(token)}`);
      },
    });
    await feedApp.register(listeningRoutes);
    await feedApp.ready();
  });

  beforeEach(() => {
    findMany.mockReset();
  });

  afterAll(async () => {
    await feedApp.close();
  });

  it("returns each mention item with exactly the feed's fields when the stored row holds more", async () => {
    // A row from a database that still held the dropped columns: neither may reach the answer.
    findMany.mockResolvedValue([makeMentionRow({ source: "WEBHOOK", channelId: "chan-1" })]);
    // Typed by the port's keys, so the expected item can name no field the DTO lacks.
    const expectedItem: Record<keyof MentionDTO, unknown> = {
      id: "m-1",
      accountId: "acc-1",
      projectId: PROJECT_ID,
      provider: "X",
      externalId: "ext-1",
      trackedTermId: "t-1",
      trackedTermKind: "BRAND",
      authorName: "Fan",
      authorHandle: "fan",
      authorAvatarUrl: null,
      authorProviderId: "u-1",
      url: "https://x.com/i/web/status/ext-1",
      body: "loving acme",
      lang: "en",
      mediaUrls: [],
      sentimentScore: 0.8,
      sentimentLabel: "POSITIVE",
      providerCreatedAt: "2026-04-10T00:00:00.000Z",
      ingestedAt: "2026-04-10T01:00:00.000Z",
      createdAt: "2026-04-10T01:05:00.000Z",
      updatedAt: "2026-04-10T01:10:00.000Z",
    };

    const res = await feedApp.inject({
      method: "GET",
      url: `/listening/mentions?projectId=${PROJECT_ID}`,
      headers: { authorization: `Bearer ${fakeToken("acc-1")}` },
    });

    assert.strictEqual(res.statusCode, 200);
    assert.deepStrictEqual(res.json(), {
      ok: true,
      data: { items: [expectedItem], nextCursor: null, hasMore: false },
    });
  });
});
