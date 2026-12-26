/**
 * @file GetConversationQuery.test.ts
 * @description Unit tests for GetConversationQuery: the whole answer for a stored conversation,
 *   and the failures for an id that is not valid and for one no conversation has.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { err, ok } from "@shared/types";
import { SocialConversation } from "@core/domain/entities/SocialConversation.js";
import { EntityNotFoundError } from "@core/domain/errors/index.js";
import type { SocialConversationRepository } from "@core/domain/repositories/SocialConversationRepository.js";
import { AccountId, ChannelId, ProjectId } from "@core/domain/value-objects/index.js";
import { GetConversationQuery } from "../../src/GetConversationQuery.js";

const LAST_MESSAGE_AT = new Date("2026-05-20T09:30:00.000Z");

/** A conversation as the domain opens it, before any message is counted. */
function makeConversation(): SocialConversation {
  const created = SocialConversation.create({
    accountId: AccountId.fromStringUnsafe("7a1f0c52-3b9e-4d68-8c27-5e4f9a6b1d30"),
    projectId: ProjectId.fromStringUnsafe("9b2d6f3e-6c1a-4d0e-8b7f-2a5c4e1d3f60"),
    channelId: ChannelId.fromStringUnsafe("1c4b7a52-8e3d-4f6a-9d20-5b8e7c6a4f31"),
    provider: "INSTAGRAM",
    subject: "Refund request",
    rootProviderMessageId: "root-1",
    lastMessageAt: LAST_MESSAGE_AT,
  });
  if (!created.ok) throw created.error;
  return created.value;
}

describe("GetConversationQuery", () => {
  const findById = vi.fn();
  const query = new GetConversationQuery({ findById } as unknown as SocialConversationRepository);

  beforeEach(() => {
    findById.mockReset();
  });

  it("answers every field of the stored conversation and no other", async () => {
    const conversation = makeConversation();
    findById.mockResolvedValue(ok(conversation));

    const result = await query.execute({ conversationId: conversation.id.value });

    expect(result).toStrictEqual(
      ok({
        id: conversation.id.value,
        accountId: "7a1f0c52-3b9e-4d68-8c27-5e4f9a6b1d30",
        projectId: "9b2d6f3e-6c1a-4d0e-8b7f-2a5c4e1d3f60",
        channelId: "1c4b7a52-8e3d-4f6a-9d20-5b8e7c6a4f31",
        provider: "INSTAGRAM",
        subject: "Refund request",
        messageCount: 0,
        lastMessageAt: LAST_MESSAGE_AT,
        isResolved: false,
        resolvedAt: null,
        resolvedById: null,
        rootProviderMessageId: "root-1",
        createdAt: conversation.createdAt,
        updatedAt: conversation.updatedAt,
      })
    );
  });

  it("answers VALIDATION_FAILED for an empty id, without reading the store", async () => {
    const result = await query.execute({ conversationId: "" });

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(findById).not.toHaveBeenCalled();
  });

  it("answers NOT_FOUND when no conversation has the id", async () => {
    const unknownId = makeConversation().id.value;
    findById.mockResolvedValue(err(new EntityNotFoundError("SocialConversation", unknownId)));

    const result = await query.execute({ conversationId: unknownId });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
  });
});
