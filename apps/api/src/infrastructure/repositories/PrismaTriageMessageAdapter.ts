/**
 * @file PrismaTriageMessageAdapter.ts
 * @description Prisma adapter for TriageMessagePort.
 *              Loads social messages, conversation context, and persists triage results.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import type { TriageMessagePort } from "@core/inbox/TriageInboxMessageUseCase.js";
import { createLogger } from "../../lib/logger.js";

const logger = createLogger("triage-adapter");

export class PrismaTriageMessageAdapter implements TriageMessagePort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method loadMessage
   * @description Loads a social message by ID for triage processing.
   * @param messageId - The id of the message to triage
   * @returns The message's id, body, provider, author handle and conversation, or null when no
   *   message has that id
   */
  async loadMessage(messageId: string): Promise<{
    id: string;
    body: string;
    provider: string;
    authorHandle: string | null;
    conversationId: string | null;
  } | null> {
    const message = await this.prisma.socialMessage.findUnique({
      where: { id: messageId },
      select: {
        id: true,
        body: true,
        provider: true,
        authorHandle: true,
        conversationId: true,
      },
    });
    return message;
  }

  /**
   * @method getConversationContext
   * @description Retrieves recent messages from a conversation for context.
   * @param conversationId - The conversation the triaged message belongs to
   * @param limit - The most messages to return
   * @returns The bodies of the conversation's latest messages, newest first
   */
  async getConversationContext(conversationId: string, limit: number): Promise<string[]> {
    const messages = await this.prisma.socialMessage.findMany({
      where: { conversationId },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: { body: true },
    });
    return messages.map((m) => m.body);
  }

  /**
   * @method updateMessageTriage
   * @description Persists AI triage results on a social message. Guarded by
   *   `aiProcessedAt IS NULL` in the WHERE clause so a second concurrent
   *   triage attempt for the same messageId silently no-ops instead of
   *   overwriting the first triage's priority/sentiment/replies. The
   *   guard is atomic at the SQL layer (single UPDATE with two predicates);
   *   no read-then-write race. When the update affects zero rows, the
   *   message was already triaged — log INFO and return success (caller
   *   treats it as idempotent success).
   * @param messageId - The id of the triaged message
   * @param data - The priority, the suggested replies, the sentiment score and the time triage ran
   */
  async updateMessageTriage(
    messageId: string,
    data: {
      priority: string;
      suggestedReplies: string[];
      sentimentScore: number;
      aiProcessedAt: Date;
    }
  ): Promise<void> {
    const result = await this.prisma.socialMessage.updateMany({
      where: { id: messageId, aiProcessedAt: null },
      data: {
        priority: data.priority as "URGENT" | "HIGH" | "NORMAL" | "LOW",
        suggestedReplies: data.suggestedReplies,
        sentimentScore: data.sentimentScore,
        aiProcessedAt: data.aiProcessedAt,
      },
    });

    if (result.count === 0) {
      logger.info(
        { messageId },
        "Triage skipped — message was already triaged (aiProcessedAt set)"
      );
    }
  }
}
