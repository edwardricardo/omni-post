/**
 * @file AuditLogRepository.ts
 * @description Repository port for audit-trail persistence — defines the contract for writing audit entries and detaching a deleted user from them, independent of storage technology.
 * @layer domain
 */

/**
 * Actor-type discriminator for an audit entry, modeled as a const-object union
 * (single source of truth; fitness #3 — no raw string union, no `any`). The
 * literal values are assignable to the generated Prisma `$Enums.AuditActorType`.
 *
 * - `SYSTEM`  — no actor FK (scheduled jobs, background processors)
 * - `ADMIN`   — attributed via `userId` → `AdminUser`
 * - `CUSTOMER`— attributed via `customerUserId` → `CustomerUser`
 */
export const AUDIT_ACTOR_TYPE = {
  SYSTEM: "SYSTEM",
  ADMIN: "ADMIN",
  CUSTOMER: "CUSTOMER",
} as const;

/** Union of the three audit actor-type values. */
export type AuditActorType = (typeof AUDIT_ACTOR_TYPE)[keyof typeof AUDIT_ACTOR_TYPE];

/**
 * @description Derive the actor discriminator from the actor FKs, ALWAYS winning
 * over an explicit `actorType` when an FK is present: `userId` → `ADMIN`,
 * `customerUserId` → `CUSTOMER`. An explicit `actorType` is honored ONLY when
 * neither FK is set (e.g. an explicit `SYSTEM` on a system row — redundant
 * but harmless). Derivation-wins makes a mislabeled row (an explicit
 * `SYSTEM` passed alongside a set FK) structurally impossible instead of
 * merely detectable by a reconciliation query — the same philosophy as the
 * database exclusive-arc CHECK. Technology-free pure function: the single
 * source of truth for every direct writer that bypasses the compiler-forced
 * `actorType` on `AuditLogCreateInput` — via an `as Parameters<>` cast
 * (`AuditService.log`) or a raw create payload (`emitAudit`).
 *
 * @method deriveActorType
 * @param fields - Candidate actor FK(s) and/or an explicit `actorType`
 * @returns The resolved `AuditActorType` per the FK-wins rule
 */
export function deriveActorType(fields: {
  userId?: string;
  customerUserId?: string;
  actorType?: AuditActorType;
}): AuditActorType {
  if (fields.userId) return AUDIT_ACTOR_TYPE.ADMIN;
  if (fields.customerUserId) return AUDIT_ACTOR_TYPE.CUSTOMER;
  if (fields.actorType) return fields.actorType;
  return AUDIT_ACTOR_TYPE.SYSTEM;
}

/**
 * @description Normalize a direct writer's actor input into a single, arc-safe shape
 * that can never carry both FKs at once. This is the write-side complement to the database
 * exclusive-arc CHECK (`num_nonnulls(userId, customerUserId) <= 1`): rather than
 * let a caller that mistakenly forwards both FKs reach the constraint — where each
 * writer's non-rethrowing catch would silently DROP the audit row — the invalid
 * dual-FK state is made unrepresentable in the value returned here, so the row
 * always persists.
 *
 * `actorType` is resolved by {@link deriveActorType} (reused, never duplicated).
 * When BOTH FKs are present the derived type is `ADMIN` (userId wins), so the
 * customer FK is dropped and `droppedFk` is set to `"customerUserId"`, giving the
 * caller a signal to warn about its own bug. Otherwise whichever single FK is
 * present passes through untouched. The result never contains both FKs.
 *
 * A pure, technology-free function: no logging, no I/O — the warning is the
 * caller's responsibility so the domain stays free of infrastructure concerns.
 * FK presence follows the same truthiness rule as {@link deriveActorType}, so a
 * `null` or empty-string FK is treated as absent.
 *
 * @method normalizeAuditActorInput
 * @param input - Candidate actor FK(s) (possibly `null`) and/or an explicit `actorType`
 * @returns The resolved `actorType`, at most one FK, and `droppedFk` when a
 *   conflicting customer FK was discarded in favor of the admin FK
 */
export function normalizeAuditActorInput(input: {
  userId?: string | null;
  customerUserId?: string | null;
  actorType?: AuditActorType;
}): {
  actorType: AuditActorType;
  userId?: string;
  customerUserId?: string;
  droppedFk?: "customerUserId";
} {
  const userId = input.userId ? input.userId : undefined;
  const customerUserId = input.customerUserId ? input.customerUserId : undefined;
  const actorType = deriveActorType({
    ...(userId !== undefined && { userId }),
    ...(customerUserId !== undefined && { customerUserId }),
    ...(input.actorType !== undefined && { actorType: input.actorType }),
  });

  if (userId !== undefined && customerUserId !== undefined) {
    // userId wins (ADMIN); the customer FK is discarded so the exclusive arc
    // holds by construction and the caller can be warned about its bug.
    return { actorType, userId, droppedFk: "customerUserId" };
  }

  return {
    actorType,
    ...(userId !== undefined && { userId }),
    ...(customerUserId !== undefined && { customerUserId }),
  };
}

/**
 * Fields required to persist a single audit-trail entry.
 *
 * Optional keys are omitted (never set to `undefined`) so the adapter can
 * conditionally include only the columns that carry a value.
 */
export interface AuditLogCreateInput {
  action: string;
  /**
   * Actor discriminator — REQUIRED so every port write explicitly claims its
   * actor. Compiler-forces callers to declare SYSTEM / ADMIN / CUSTOMER rather
   * than relying on the DB default, so a customer write can never silently
   * degrade to a SYSTEM-labeled row.
   */
  actorType: AuditActorType;
  resource?: string;
  resourceId?: string;
  userId?: string;
  /** CUSTOMER actor FK → `CustomerUser`; exclusive with `userId` (DB CHECK). */
  customerUserId?: string;
  /**
   * Account scope for searchability — does NOT enforce isolation.
   *
   * AuditLog is kept in the tenant-guard denylist so admin compliance flows
   * can read cross-account without `withSystemContext` wrapping (immutable
   * evidence canon).
   */
  accountId?: string;
  ipAddress?: string;
  userAgent?: string;
  details: Record<string, unknown>;
  success: boolean;
  /** Failure detail recorded when `success` is false. */
  error?: string;
}

/**
 * Port interface for audit-trail persistence.
 *
 * Consumers receive this interface via constructor injection — they never
 * import a concrete Prisma implementation directly.
 */
export interface AuditLogRepository {
  /**
   * Persist a single audit-trail entry.
   *
   * @param input - Audit entry fields
   */
  create(input: AuditLogCreateInput): Promise<void>;

  /**
   * Detach a user from their audit entries by nulling the userId, preserving
   * the entries for compliance after the user is deleted.
   *
   * @param userId - Acting user's ID to anonymize
   * @returns Count of audit entries updated
   */
  anonymizeUser(userId: string): Promise<number>;
}
