/**
 * @file InMemoryAuditLogRepository.ts
 * @description In-memory implementation of AuditLogRepository for unit tests.
 *              Lets tests exercise AuditableService subclasses (and the audit
 *              port contract) without a real database. Stores rows in insert
 *              order in `rows`, which the cases read directly.
 *              `create` also enforces the exclusive-arc invariant the real
 *              database CHECK (`num_nonnulls(userId, customerUserId) <= 1`)
 *              guarantees, throwing on a dual-FK row so a normalization escape
 *              fails loudly in unit tests instead of silently persisting an
 *              invalid actor.
 * @layer infrastructure
 */

import type {
  AuditActorType,
  AuditLogRepository,
  AuditLogCreateInput,
} from "@core/domain/repositories/AuditLogRepository.js";

/** One stored audit row, the shape of the `AuditLog` table's columns. */
export interface InMemoryAuditRow {
  id: string;
  userId: string | null;
  customerUserId: string | null;
  actorType: AuditActorType;
  accountId: string | null;
  action: string;
  resource: string | null;
  resourceId: string | null;
  details: unknown;
  ipAddress: string | null;
  userAgent: string | null;
  success: boolean;
  error: string | null;
  createdAt: Date;
}

export class InMemoryAuditLogRepository implements AuditLogRepository {
  readonly rows: InMemoryAuditRow[] = [];
  private seq = 0;

  /**
   * @method create
   * @description Stores an audit row; throws when both a user id and a customer user id are given.
   * @param input - The audit entry to store
   */
  async create(input: AuditLogCreateInput): Promise<void> {
    if (input.userId !== undefined && input.customerUserId !== undefined) {
      // Mirror the DB exclusive-arc CHECK so a dual-FK escape is caught here.
      throw new Error(
        'new row for relation "AuditLog" violates check constraint "AuditLog_actor_exclusive_arc_check"'
      );
    }
    this.rows.push({
      id: `log-${++this.seq}`,
      userId: input.userId ?? null,
      customerUserId: input.customerUserId ?? null,
      actorType: input.actorType,
      accountId: input.accountId ?? null,
      action: input.action,
      resource: input.resource ?? null,
      resourceId: input.resourceId ?? null,
      details: input.details,
      ipAddress: input.ipAddress ?? null,
      userAgent: input.userAgent ?? null,
      success: input.success,
      error: input.error ?? null,
      createdAt: new Date(this.seq), // monotonic insert order
    });
  }

  /**
   * @method anonymizeUser
   * @description Clears the user reference of every row written for one user.
   * @param userId - The user whose rows are anonymized
   * @returns How many rows changed
   */
  async anonymizeUser(userId: string): Promise<number> {
    let count = 0;
    for (const row of this.rows) {
      if (row.userId === userId) {
        row.userId = null;
        count += 1;
      }
    }
    return count;
  }
}
