/**
 * @file ListConversationNotesQuery.ts
 * @description CQRS query that returns all non-deleted notes for a conversation.
 * @layer application
 */

import { type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError, USE_CASE_ERRORS } from "@core/application/UseCase.js";
import type { ConversationNoteRepository } from "@core/domain/repositories/ConversationNoteRepository.js";
import type { SocialConversationRepository } from "@core/domain/repositories/SocialConversationRepository.js";
import { requireOwnConversation } from "./requireOwnConversation.js";

/**
 * Input DTO for listing conversation notes.
 */
export interface ListConversationNotesInput {
  conversationId: string;
  accountId: string;
}

/**
 * Output DTO representing a single note in the list.
 */
export interface ConversationNoteDTO {
  id: string;
  conversationId: string;
  authorId: string;
  body: string;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * @class ListConversationNotesQuery
 * @description Returns all active (non-deleted) notes for a given conversation.
 */
export class ListConversationNotesQuery implements UseCase<
  ListConversationNotesInput,
  ConversationNoteDTO[],
  UseCaseError
> {
  constructor(
    private readonly noteRepo: ConversationNoteRepository,
    private readonly conversationRepo: SocialConversationRepository
  ) {}

  /**
   * @method execute
   * @description Fetches the notes of a conversation of the account and maps them to DTOs;
   *   `NOT_FOUND` when the account has no such conversation.
   * @param input - Contains the conversationId and the accountId
   * @returns Result containing an array of note DTOs
   */
  async execute(
    input: ListConversationNotesInput
  ): Promise<Result<ConversationNoteDTO[], UseCaseError>> {
    try {
      const own = await requireOwnConversation(
        this.conversationRepo,
        input.conversationId,
        input.accountId
      );
      if (!own.ok) return own;

      const notes = await this.noteRepo.findByConversation(input.conversationId);

      const dtos: ConversationNoteDTO[] = notes.map((note) => ({
        id: note.id,
        conversationId: note.conversationId,
        authorId: note.authorId,
        body: note.body,
        createdAt: note.createdAt,
        updatedAt: note.updatedAt,
      }));

      return ok(dtos);
    } catch (error: unknown) {
      return err(
        new UseCaseError(
          "Failed to list conversation notes",
          USE_CASE_ERRORS.INTERNAL_ERROR,
          error instanceof Error ? error : undefined
        )
      );
    }
  }
}
