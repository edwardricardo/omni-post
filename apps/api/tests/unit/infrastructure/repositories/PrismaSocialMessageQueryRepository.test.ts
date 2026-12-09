/**
 * @file PrismaSocialMessageQueryRepository.test.ts
 * @description Unit tests for PrismaSocialMessageQueryRepository — pins the inbox message
 *   DTO to exactly the fields of the SocialMessageDTO port, so a property a stored row
 *   carries beyond them never reaches the read model. Prisma mocked.
 * @layer infrastructure
 */

import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { PrismaSocialMessageQueryRepository } from "../../../../src/infrastructure/repositories/PrismaSocialMessageQueryRepository.js";
import type { SocialMessageDTO } from "@core/domain/repositories/SocialMessageQueryRepository.js";
import type { PrismaClient } from "@infra/prisma";

function makeMockPrisma() {
  const findMany = vi.fn();
  const prisma = { socialMessage: { findMany } } as unknown as PrismaClient;
  return { prisma, findMany };
}

/** One stored inbox message as the mocked Prisma client returns it. */
function makeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "msg-1",
    accountId: "acc-1",
    projectId: "proj-1",
    channelId: "chan-1",
    conversationId: "conv-1",
    provider: "INSTAGRAM",
    providerMessageId: "ig-m-1",
    providerParentId: "ig-p-1",
    messageType: "COMMENT",
    authorName: "Commenter",
    authorHandle: "@commenter",
    authorAvatarUrl: "https://cdn.example.test/c.png",
    authorProviderId: "ig-author-1",
    body: "nice post",
    mediaUrls: ["https://cdn.example.test/m.png"],
    relatedPostId: "post-1",
    status: "READ",
    assigneeId: "user-1",
    isArchived: false,
    priority: "HIGH",
    sentimentScore: -0.25,
    suggestedReplies: ["Thanks!"],
    aiProcessedAt: new Date("2026-05-20T10:01:00Z"),
    crmContactId: "crm-1",
    providerCreatedAt: new Date("2026-05-20T10:00:00Z"),
    createdAt: new Date("2026-05-20T10:00:30Z"),
    updatedAt: new Date("2026-05-20T10:02:00Z"),
    ...overrides,
  };
}

describe("PrismaSocialMessageQueryRepository.findInbox", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns a DTO holding exactly the port's fields when the stored row carries one more", async () => {
    const { prisma, findMany } = makeMockPrisma();
    // A stale row still carrying the link to a webhook event: it must not reach the DTO.
    findMany.mockResolvedValue([makeRow({ webhookEventId: "wh-evt-1" })]);
    const repo = new PrismaSocialMessageQueryRepository(prisma);
    // Typed as the port, so the expected object holds the DTO's fields and no other.
    const expected: SocialMessageDTO = {
      id: "msg-1",
      accountId: "acc-1",
      projectId: "proj-1",
      channelId: "chan-1",
      conversationId: "conv-1",
      provider: "INSTAGRAM",
      providerMessageId: "ig-m-1",
      providerParentId: "ig-p-1",
      messageType: "COMMENT",
      authorName: "Commenter",
      authorHandle: "@commenter",
      authorAvatarUrl: "https://cdn.example.test/c.png",
      authorProviderId: "ig-author-1",
      body: "nice post",
      mediaUrls: ["https://cdn.example.test/m.png"],
      relatedPostId: "post-1",
      status: "READ",
      assigneeId: "user-1",
      isArchived: false,
      priority: "HIGH",
      sentimentScore: -0.25,
      suggestedReplies: ["Thanks!"],
      aiProcessedAt: new Date("2026-05-20T10:01:00Z"),
      crmContactId: "crm-1",
      providerCreatedAt: new Date("2026-05-20T10:00:00Z"),
      createdAt: new Date("2026-05-20T10:00:30Z"),
      updatedAt: new Date("2026-05-20T10:02:00Z"),
    };

    const page = await repo.findInbox({ accountId: "acc-1" }, { limit: 20 });

    // Strict equality on the whole page: a key the mapping adds, even one holding
    // `undefined`, fails here.
    assert.deepStrictEqual(page, { items: [expected], nextCursor: null, hasMore: false });
  });
});
