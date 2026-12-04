/**
 * @file types.ts
 * @description Public types for the outbox dead-letter hook module: one archived outbox event that
 *              exhausted its retries, field for field the row the admin list endpoint sends, and
 *              the paginated list of them.
 * @layer infrastructure
 */

export interface OutboxDeadLetterEntry {
  id: string;
  originalEventId: string;
  eventType: string;
  aggregateId: string;
  aggregateType: string;
  /** The event's own data, kept for a retry; the admin never renders it. */
  payload: unknown;
  failureReason: string;
  retryCount: number;
  /** ISO 8601: when the event first failed to dispatch. */
  firstFailedAt: string;
  /** ISO 8601: when the event reached the dead-letter table. */
  archivedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface OutboxDeadLetterPage {
  items: OutboxDeadLetterEntry[];
  total: number;
  page: number;
  limit: number;
}
