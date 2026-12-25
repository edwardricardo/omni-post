/**
 * @file conversationNoteUseCases.test.ts
 * @description Unit tests for ConversationNote use cases: Add, Delete, List.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { AddConversationNoteUseCase } from "@core/inbox/AddConversationNoteUseCase.js";
import { DeleteConversationNoteUseCase } from "@core/inbox/DeleteConversationNoteUseCase.js";
import { ListConversationNotesQuery } from "@core/inbox/ListConversationNotesQuery.js";
import { ConversationNote } from "@core/domain/entities/ConversationNote.js";
import { SocialConversation } from "@core/domain/entities/SocialConversation.js";
import { EntityNotFoundError } from "@core/domain/errors/DomainError.js";
import { AccountId, ChannelId, ProjectId } from "@core/domain/value-objects/EntityId.js";
import { SocialConversationId } from "@core/domain/value-objects/SocialConversationId.js";
import { err, ok } from "@shared/types";

// ============================================================================
// Mock factories
// ============================================================================

function makeNoteRepo() {
  return {
    findById: vi.fn(),
    findByConversation: vi.fn(),
    save: vi.fn(),
    softDelete: vi.fn(),
  };
}

const CONVERSATION = "7c9e6679-7425-40de-944b-e07fc1f90ae7";

const ACCOUNT = AccountId.fromStringUnsafe("0f8fad5b-d9cb-469f-a165-70867728950e");

/** The store of conversations, holding one of the given account, or none. */
function makeConversationRepo(accountId: AccountId | null = ACCOUNT) {
  const now = new Date("2024-06-01T00:00:00Z");
  const id = SocialConversationId.fromStringUnsafe(CONVERSATION);
  const found =
    accountId === null
      ? err(new EntityNotFoundError("SocialConversation", CONVERSATION))
      : ok(
          SocialConversation.reconstitute({
            id,
            accountId,
            projectId: ProjectId.fromStringUnsafe("9b2d6f3e-6c1a-4d0e-8b7f-2a5c4e1d3f60"),
            channelId: ChannelId.fromStringUnsafe("1c4b7a52-8e3d-4f6a-9d20-5b8e7c6a4f31"),
            provider: "FACEBOOK",
            subject: null,
            participantCount: 1,
            messageCount: 1,
            lastMessageAt: now,
            isResolved: false,
            resolvedAt: null,
            resolvedById: null,
            rootProviderMessageId: null,
            createdAt: now,
            updatedAt: now,
          })
        );
  return {
    findById: vi.fn(async () => found),
    findByProject: vi.fn(),
    findOrCreateByRoot: vi.fn(),
    save: vi.fn(),
  };
}

function makeUnitOfWork() {
  const run = <T>(work: () => Promise<T>): Promise<T> => work();
  return {
    executeInTransaction: vi.fn(run) as typeof run & ReturnType<typeof vi.fn>,
    executeResultInTransaction: vi.fn(run) as typeof run & ReturnType<typeof vi.fn>,
  };
}

function makeTestNote(
  overrides: Partial<{ id: string; conversationId: string; authorId: string; body: string }> = {}
) {
  const now = new Date("2024-06-01T00:00:00Z");
  return ConversationNote.reconstitute({
    id: overrides.id ?? "note-001",
    conversationId: overrides.conversationId ?? CONVERSATION,
    authorId: overrides.authorId ?? "author-001",
    body: overrides.body ?? "Test note body",
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  });
}

// ============================================================================
// AddConversationNoteUseCase
// ============================================================================

describe("AddConversationNoteUseCase", () => {
  let noteRepo: ReturnType<typeof makeNoteRepo>;
  let unitOfWork: ReturnType<typeof makeUnitOfWork>;
  let useCase: AddConversationNoteUseCase;

  beforeEach(() => {
    vi.clearAllMocks();
    noteRepo = makeNoteRepo();
    unitOfWork = makeUnitOfWork();
    useCase = new AddConversationNoteUseCase(noteRepo, makeConversationRepo(), unitOfWork);
  });

  it.each([
    ["belongs to another account", AccountId.fromStringUnsafe(CONVERSATION)],
    ["does not exist", null],
  ])("returns NOT_FOUND and saves nothing when the conversation %s", async (_case, account) => {
    const foreign = new AddConversationNoteUseCase(
      noteRepo,
      makeConversationRepo(account),
      unitOfWork
    );

    const result = await foreign.execute({
      conversationId: CONVERSATION,
      authorId: "author-001",
      authorName: "Test Author",
      accountId: ACCOUNT.value,
      body: "A note",
    });

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(noteRepo.save).not.toHaveBeenCalled();
  });

  it("creates a note successfully", async () => {
    noteRepo.save.mockResolvedValue({ ok: true, value: undefined });

    const result = await useCase.execute({
      conversationId: CONVERSATION,
      authorId: "author-001",
      authorName: "Test Author",
      accountId: ACCOUNT.value,
      body: "A new internal note",
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.id).toBeTruthy();
    }
    expect(noteRepo.save).toHaveBeenCalledOnce();
    expect(unitOfWork.executeInTransaction).toHaveBeenCalledOnce();
  });

  it("returns validation error for empty body", async () => {
    const result = await useCase.execute({
      conversationId: CONVERSATION,
      authorId: "author-001",
      authorName: "Test Author",
      accountId: ACCOUNT.value,
      body: "",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_FAILED");
      expect(result.error.message).toContain("empty");
    }
    expect(noteRepo.save).not.toHaveBeenCalled();
  });

  it("returns validation error for body over 5000 chars", async () => {
    const result = await useCase.execute({
      conversationId: CONVERSATION,
      authorId: "author-001",
      authorName: "Test Author",
      accountId: ACCOUNT.value,
      body: "x".repeat(5001),
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("VALIDATION_FAILED");
    }
    expect(noteRepo.save).not.toHaveBeenCalled();
  });

  it("returns INTERNAL_ERROR when save fails", async () => {
    noteRepo.save.mockResolvedValue({ ok: false, error: new Error("DB error") });

    const result = await useCase.execute({
      conversationId: CONVERSATION,
      authorId: "author-001",
      authorName: "Test Author",
      accountId: ACCOUNT.value,
      body: "Valid note",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INTERNAL_ERROR");
    }
  });

  it("works without unit of work", async () => {
    const useCaseNoUow = new AddConversationNoteUseCase(noteRepo, makeConversationRepo());
    noteRepo.save.mockResolvedValue({ ok: true, value: undefined });

    const result = await useCaseNoUow.execute({
      conversationId: CONVERSATION,
      authorId: "author-001",
      authorName: "Test Author",
      accountId: ACCOUNT.value,
      body: "Note without UoW",
    });

    expect(result.ok).toBe(true);
    expect(unitOfWork.executeInTransaction).not.toHaveBeenCalled();
  });
});

// ============================================================================
// DeleteConversationNoteUseCase
// ============================================================================

describe("DeleteConversationNoteUseCase", () => {
  let noteRepo: ReturnType<typeof makeNoteRepo>;
  let unitOfWork: ReturnType<typeof makeUnitOfWork>;
  let useCase: DeleteConversationNoteUseCase;

  beforeEach(() => {
    vi.clearAllMocks();
    noteRepo = makeNoteRepo();
    unitOfWork = makeUnitOfWork();
    useCase = new DeleteConversationNoteUseCase(noteRepo, unitOfWork);
  });

  it("deletes a note when author matches", async () => {
    const note = makeTestNote({ authorId: "author-001" });
    noteRepo.findById.mockResolvedValue({ ok: true, value: note });
    noteRepo.save.mockResolvedValue({ ok: true, value: undefined });

    const result = await useCase.execute({
      noteId: "note-001",
      authorId: "author-001",
    });

    expect(result.ok).toBe(true);
    expect(noteRepo.save).toHaveBeenCalledOnce();
  });

  it("returns FORBIDDEN when author does not match", async () => {
    const note = makeTestNote({ authorId: "author-001" });
    noteRepo.findById.mockResolvedValue({ ok: true, value: note });

    const result = await useCase.execute({
      noteId: "note-001",
      authorId: "different-author",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("FORBIDDEN");
      expect(result.error.message).toContain("author");
    }
    expect(noteRepo.save).not.toHaveBeenCalled();
  });

  it("returns NOT_FOUND when note does not exist", async () => {
    noteRepo.findById.mockResolvedValue({ ok: false, error: new Error("Not found") });

    const result = await useCase.execute({
      noteId: "nonexistent",
      authorId: "author-001",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("NOT_FOUND");
    }
  });

  it("returns INTERNAL_ERROR when save fails during delete", async () => {
    const note = makeTestNote({ authorId: "author-001" });
    noteRepo.findById.mockResolvedValue({ ok: true, value: note });
    noteRepo.save.mockResolvedValue({ ok: false, error: new Error("DB error") });

    const result = await useCase.execute({
      noteId: "note-001",
      authorId: "author-001",
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INTERNAL_ERROR");
    }
  });
});

// ============================================================================
// ListConversationNotesQuery
// ============================================================================

describe("ListConversationNotesQuery", () => {
  let noteRepo: ReturnType<typeof makeNoteRepo>;
  let query: ListConversationNotesQuery;

  beforeEach(() => {
    vi.clearAllMocks();
    noteRepo = makeNoteRepo();
    query = new ListConversationNotesQuery(noteRepo, makeConversationRepo());
  });

  it("returns notes as DTOs", async () => {
    const note1 = makeTestNote({ id: "note-1", body: "First note" });
    const note2 = makeTestNote({ id: "note-2", body: "Second note" });
    noteRepo.findByConversation.mockResolvedValue([note1, note2]);

    const result = await query.execute({
      conversationId: CONVERSATION,
      accountId: ACCOUNT.value,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(2);
      expect(result.value[0]?.id).toBe("note-1");
      expect(result.value[0]?.body).toBe("First note");
      expect(result.value[1]?.id).toBe("note-2");
      // DTO should not include deletedAt
      expect(result.value[0]).not.toHaveProperty("deletedAt");
    }
  });

  it("returns empty array when no notes exist", async () => {
    noteRepo.findByConversation.mockResolvedValue([]);

    const result = await query.execute({
      conversationId: CONVERSATION,
      accountId: ACCOUNT.value,
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toHaveLength(0);
    }
  });

  it("returns INTERNAL_ERROR when repository throws", async () => {
    noteRepo.findByConversation.mockRejectedValue(new Error("Connection failed"));

    const result = await query.execute({
      conversationId: CONVERSATION,
      accountId: ACCOUNT.value,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("INTERNAL_ERROR");
    }
  });
});
