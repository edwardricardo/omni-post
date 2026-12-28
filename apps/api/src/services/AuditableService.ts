/**
 * @file AuditableService.ts
 * @description Base service class extending BaseService with compliance-ready audit logging
 *              for user actions, account changes, and resource modifications. The write seam
 *              is a first-class `AuditActor` discriminated union so an invalid actor
 *              combination is unrepresentable at the type level — the compile-time mirror of
 *              the database exclusive-arc CHECK.
 * @layer infrastructure
 */

import { BaseService } from "./BaseService.js";
import {
  AUDIT_ACTOR_TYPE,
  type AuditLogRepository,
} from "@core/domain/repositories/AuditLogRepository.js";
import { logger } from "../lib/logger.js";

// Audit action types (matching database schema - uses strings, not enums)
type AuditAction = string;
type AuditCategory =
  | "AUTHENTICATION"
  | "ACCOUNT"
  | "DATA"
  | "DATA_ACCESS"
  | "SECURITY"
  | "COMPLIANCE"
  | "SYSTEM"
  | "BILLING";
type AuditSeverity = "LOW" | "INFO" | "MEDIUM" | "HIGH" | "CRITICAL";

/**
 * A system actor carries no identity FK — scheduled jobs, background processors,
 * and other non-user-initiated writes.
 */
interface SystemActor {
  readonly type: typeof AUDIT_ACTOR_TYPE.SYSTEM;
}

/** An admin actor attributed via `userId` → `AdminUser`. */
export interface AdminActor {
  readonly type: typeof AUDIT_ACTOR_TYPE.ADMIN;
  readonly id: string;
}

/**
 * A customer actor attributed via `customerUserId` → `CustomerUser`. Carries the
 * account id (non-nullable on `CustomerUser`) so a customer row always names its
 * account.
 */
export interface CustomerActor {
  readonly type: typeof AUDIT_ACTOR_TYPE.CUSTOMER;
  readonly id: string;
  readonly accountId: string;
}

/**
 * The audit actor discriminated union. `writeAuditLog` maps it to port fields in
 * one mapping — the single choke point where an actor becomes columns. Because the
 * invalid dual-FK combination cannot be constructed, the type layer enforces the
 * same exclusive arc the database CHECK enforces.
 */
export type AuditActor = SystemActor | AdminActor | CustomerActor;

/**
 * Factory helpers for the audit actor union. The seam is the only place a human
 * chooses the actor; these helpers make that choice total and the invalid
 * combination a compile error.
 */
export const auditActor = {
  admin: (id: string): AdminActor => ({ type: AUDIT_ACTOR_TYPE.ADMIN, id }),
  customer: (id: string, accountId: string): CustomerActor => ({
    type: AUDIT_ACTOR_TYPE.CUSTOMER,
    id,
    accountId,
  }),
} as const;

export interface AuditLogEntry {
  action: AuditAction;
  category: AuditCategory;
  severity: AuditSeverity;
  actor: AuditActor;
  accountId?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
  /** The code of the refusal or failure; the row is stored as failed with it. Absent: stored as successful. */
  failure?: string;
}

export interface UserActionOptions {
  action: AuditAction;
  category: AuditCategory;
  severity?: AuditSeverity;
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
  /** The code of the refusal or failure, stored as `AuditLogEntry.failure` says. */
  failure?: string;
}

export interface AccountActionOptions extends UserActionOptions {
  accountId: string;
}

/**
 * Auditable Service - Base class for services requiring audit logging
 * Extends BaseService with audit trail capabilities
 */
export abstract class AuditableService extends BaseService {
  /**
   * @param serviceName - Human-readable service name for log context.
   * @param auditLog - Audit-trail persistence port. Required: audit logging is
   *   compliance-critical, so there is no silent no-op fallback. Tests inject an
   *   in-memory implementation.
   */
  constructor(
    serviceName: string,
    protected readonly auditLog: AuditLogRepository
  ) {
    super(serviceName);
  }

  /**
   * Log an account-level action (subscription, billing, settings)
   *
   * @example
   * await this.logAccountAction(auditActor.admin(userId), {
   *   accountId: account.id,
   *   action: 'SUBSCRIPTION_UPGRADE',
   *   category: 'BILLING',
   *   severity: 'HIGH',
   *   details: { from: 'FREE', to: 'PRO', billingCycle: 'MONTHLY' }
   * });
   */
  protected async logAccountAction(
    actor: AuditActor,
    options: AccountActionOptions
  ): Promise<void> {
    const entry: AuditLogEntry = {
      action: options.action,
      category: options.category,
      severity: options.severity || "MEDIUM",
      actor,
      accountId: options.accountId,
      ...(options.details !== undefined && { details: options.details }),
      ...(options.ipAddress !== undefined && { ipAddress: options.ipAddress }),
      ...(options.userAgent !== undefined && { userAgent: options.userAgent }),
      ...(options.failure !== undefined && { failure: options.failure }),
    };

    await this.writeAuditLog(entry);
  }

  /**
   * Log security-related events (MFA, password changes, permission changes)
   *
   * @example
   * await this.logSecurityEvent(auditActor.admin(userId), accountId, {
   *   action: 'MFA_ENABLED',
   *   severity: 'HIGH',
   *   details: { method: 'totp' }
   * });
   */
  protected async logSecurityEvent(
    actor: AuditActor,
    accountId: string,
    options: Omit<UserActionOptions, "category">
  ): Promise<void> {
    await this.logAccountAction(actor, {
      accountId,
      category: "SECURITY",
      ...options,
    });
  }

  /**
   * Write audit log entry to database. The single choke point that maps the
   * `AuditActor` union to port columns in ONE mapping: ADMIN → userId, CUSTOMER →
   * customerUserId (+ accountId from the actor when the entry has none), SYSTEM →
   * neither; always `actorType`. Can be overridden for custom storage.
   *
   * Note: Maps AuditableService structure to the Prisma AuditLog schema
   * - action: stored as-is
   * - category/severity: stored in details for queryability
   */
  protected async writeAuditLog(entry: AuditLogEntry): Promise<void> {
    try {
      // Merge category/severity into details for storage
      const enrichedDetails = {
        ...(entry.details || {}),
        category: entry.category,
        severity: entry.severity,
        ...(entry.metadata || {}),
      };

      const actor = entry.actor;
      const actorFields =
        actor.type === AUDIT_ACTOR_TYPE.ADMIN
          ? { userId: actor.id }
          : actor.type === AUDIT_ACTOR_TYPE.CUSTOMER
            ? { customerUserId: actor.id }
            : {};
      // An explicit entry-level accountId wins; a customer actor otherwise
      // supplies its own account so the row stays visible to its account trail.
      const resolvedAccountId =
        entry.accountId ?? (actor.type === AUDIT_ACTOR_TYPE.CUSTOMER ? actor.accountId : undefined);

      await this.auditLog.create({
        action: entry.action,
        actorType: actor.type,
        details: enrichedDetails,
        // An entry that names no failure is a completed action.
        success: entry.failure === undefined,
        ...(entry.failure !== undefined && { error: entry.failure }),
        ...actorFields,
        ...(resolvedAccountId !== undefined && { accountId: resolvedAccountId }),
        ...(entry.ipAddress && { ipAddress: entry.ipAddress }),
        ...(entry.userAgent && { userAgent: entry.userAgent }),
      });
    } catch (error) {
      // Log audit logging failure (don't throw to avoid breaking main operation)
      logger.error(
        {
          err: error instanceof Error ? error : new Error(String(error)),
          entry,
        },
        "Failed to write audit log"
      );
    }
  }
}
