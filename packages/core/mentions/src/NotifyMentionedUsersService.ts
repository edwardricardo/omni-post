/**
 * @file NotifyMentionedUsersService.ts
 * @description Application service that parses @mentions from text content
 *   and creates notifications for each uniquely mentioned active Member of the
 *   author's Organization. Skips self-mentions (when the mentioner mentions themselves).
 * @layer application
 */

import { MentionParser } from "@core/domain/services/MentionParser.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { LoggerPort, NotificationDispatchPort } from "@ports/core";
import { NOTIFICATION_TYPES } from "@core/domain/value-objects/NotificationType.js";
import {
  MENTION_CONTEXT,
  type MentionContextType,
} from "@core/domain/value-objects/MentionContext.js";

export { MENTION_CONTEXT, type MentionContextType };

/**
 * Input for the notification service.
 */
export interface NotifyMentionedUsersInput {
  /** The text containing @mention markup */
  readonly text: string;
  /** The author's Organization; only its Members are notified */
  readonly accountId: string;
  /** Team member ID of the user who wrote the text */
  readonly mentionedById: string;
  /** Display name of the user who wrote the text (for notification body) */
  readonly mentionedByName: string;
  /** The context type where the mention occurred */
  readonly context: MentionContextType;
  /** The resource ID associated with the context (e.g. conversationId, taskId) */
  readonly contextId: string;
}

/**
 * @class NotifyMentionedUsersService
 * @description Parses mentions from text and creates in-app notifications
 *   for each uniquely mentioned active Member of the author's Organization.
 *   Self-mentions are ignored.
 */
export class NotifyMentionedUsersService {
  constructor(
    private readonly notifications: NotificationDispatchPort,
    private readonly customerUsers: CustomerUserRepository,
    private readonly logger: LoggerPort
  ) {}

  /**
   * @method notify
   * @description Parses the text for @mentions, deduplicates them, filters
   *   out self-mentions, and creates a MENTION notification for each id that is an
   *   active Member of the author's Organization. Any other id is dropped without a
   *   trace in the answer or the logs: the author chose it, and either would tell the
   *   author whether it exists elsewhere. When the Members cannot be read, nobody is
   *   notified.
   * @param input - Text, author info, and context details
   * @returns Array of notification IDs that were successfully created
   */
  async notify(input: NotifyMentionedUsersInput): Promise<string[]> {
    const uniqueIds = MentionParser.extractUniqueIds(input.text);

    // Filter out self-mentions
    const mentionedIds = uniqueIds.filter((id) => id !== input.mentionedById);

    if (mentionedIds.length === 0) {
      return [];
    }

    const memberIds = await this.readActiveMemberIds(input.accountId);
    const recipientIds = mentionedIds.filter((id) => memberIds.has(id));

    const contextLabel = this.formatContextLabel(input.context);
    const notificationIds: string[] = [];

    for (const recipientId of recipientIds) {
      const result = await this.notifications.dispatch({
        recipientId,
        type: NOTIFICATION_TYPES.MENTION,
        title: `${input.mentionedByName} mentioned you`,
        body: `You were mentioned in a ${contextLabel}`,
        resourceType: input.context,
        resourceId: input.contextId,
        actorId: input.mentionedById,
        actorName: input.mentionedByName,
        metadata: {
          accountId: input.accountId,
          context: input.context,
          contextId: input.contextId,
        },
      });

      if (result.ok && result.value.id) {
        notificationIds.push(result.value.id);
      }
    }

    return notificationIds;
  }

  /**
   * @method readActiveMemberIds
   * @description Reads the ids of the active Members of one Organization. A failed read
   *   is logged and answers no id at all, because the callers do not await the
   *   notification: a rejection would reach nobody.
   * @param accountId - The Organization whose Members are read
   * @returns The active Members' ids, empty when the read fails
   */
  private async readActiveMemberIds(accountId: string): Promise<ReadonlySet<string>> {
    try {
      const members = await this.customerUsers.findByAccountId(accountId);
      return new Set(members.filter((member) => member.isActive).map((member) => member.id));
    } catch (error: unknown) {
      this.logger.warn(
        {
          err: error,
          accountId,
          layer: "application",
          operation: "notifyMentionedUsers.readMembers",
        },
        "Mentioned Members not notified: the member lookup failed"
      );
      return new Set();
    }
  }

  /**
   * @method formatContextLabel
   * @description Returns a human-readable label for the mention context type.
   * @param context - The context type
   * @returns Formatted string for display in notification body
   */
  private formatContextLabel(context: MentionContextType): string {
    switch (context) {
      case MENTION_CONTEXT.CONVERSATION_NOTE:
        return "conversation note";
      case MENTION_CONTEXT.TASK:
        return "task";
      case MENTION_CONTEXT.POST_COMMENT:
        return "post comment";
    }
  }
}
