/**
 * @file requireOwnConversation.ts
 * @description The check a note's use cases make before they read or write one: a note row names
 *              no account, so its conversation's is the one compared with the caller's.
 * @layer application
 */

import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { UseCaseError } from "@core/application/UseCase.js";
import type { SocialConversationRepository } from "@core/domain/repositories/SocialConversationRepository.js";
import { SocialConversationId } from "@core/domain/value-objects/SocialConversationId.js";

/**
 * @function requireOwnConversation
 * @description Checks that a conversation exists in an account. One of another account answers as
 *   one that does not exist, so the answer never confirms it does.
 * @param conversations - Where conversations are read
 * @param conversationId - The conversation
 * @param accountId - The account it must belong to
 * @returns `ok`, `VALIDATION_FAILED` for a malformed id, or `NOT_FOUND`
 */
export async function requireOwnConversation(
  conversations: SocialConversationRepository,
  conversationId: string,
  accountId: string
): Promise<Result<void, UseCaseError>> {
  const id = SocialConversationId.fromString(conversationId);
  if (!id.ok) {
    return err(UseCaseError.of(COMMON_ERRORS.VALIDATION_FAILED));
  }

  const found = await conversations.findById(id.value);
  if (!found.ok || found.value.accountId.value !== accountId) {
    return err(UseCaseError.of(COMMON_ERRORS.NOT_FOUND));
  }
  return ok(undefined);
}
