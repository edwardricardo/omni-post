/**
 * @file types.ts
 * @description Public types for the outbox dead-letter hook module: one archived outbox event that
 *              exhausted its retries, field for field what the admin list endpoint sends of it,
 *              and the paginated list of them.
 * @layer infrastructure
 */

export interface OutboxDeadLetterEntry {
  id: string;
  eventType: string;
  aggregateId: string;
  failureReason: string;
  retryCount: number;
  /** ISO 8601: when the event first failed to dispatch. */
  firstFailedAt: string;
  /** ISO 8601: when the event reached the dead-letter table. */
  archivedAt: string;
}

export interface OutboxDeadLetterPage {
  items: OutboxDeadLetterEntry[];
  total: number;
  page: number;
  limit: number;
}
