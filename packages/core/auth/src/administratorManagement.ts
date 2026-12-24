/**
 * @file administratorManagement.ts
 * @description What the use cases that manage administrators share: the operations of the ports
 *   they call, the audit record that names the acting administrator, the read of the administrator
 *   they act on, and the transaction that keeps a change and its record together.
 * @layer application
 */

import { AUTH_ERRORS, COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { UseCaseError } from "@core/application/UseCase.js";
import type { AdminSessionRepository } from "@core/domain/repositories/AdminSessionRepository.js";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import {
  AUDIT_ACTOR_TYPE,
  type AuditLogRepository,
} from "@core/domain/repositories/AuditLogRepository.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { RoleDto, RoleRepository } from "@core/domain/repositories/RoleRepository.js";
import { asCause, runInTransaction } from "./singleUsePassword.js";

/** The resource every audit record of these use cases is about. */
const AUDITED_RESOURCE = "AdminUser";

/** The action each use case's audit record names. */
export const ADMINISTRATOR_ACTIONS = {
  CREATED: "ADMINISTRATOR_CREATED",
  UPDATED: "ADMINISTRATOR_UPDATED",
  DEACTIVATED: "ADMINISTRATOR_DEACTIVATED",
  REACTIVATED: "ADMINISTRATOR_REACTIVATED",
} as const;

/** One action of `ADMINISTRATOR_ACTIONS`. */
export type AdministratorAction =
  (typeof ADMINISTRATOR_ACTIONS)[keyof typeof ADMINISTRATOR_ACTIONS];

/** The operations of the administrators' repository these use cases call. */
export type ManagedAdministratorRepository = Pick<
  AdminUserRepositoryPort,
  "findById" | "findByEmail" | "findByRoleId" | "create" | "update"
>;

/** The one operation of the roles' repository these use cases call. */
export type AdministratorRoleLookup = Pick<RoleRepository, "findByName">;

/** The one operation of the sessions' repository these use cases call. */
export type AdministratorSessionCloser = Pick<AdminSessionRepository, "revokeAllForUser">;

/** The one operation of the audit log these use cases call. */
export type AdministratorAuditLog = Pick<AuditLogRepository, "create">;

/** What an administrator did to another, as its audit record states it. */
export interface AdministratorActionRecord {
  readonly action: AdministratorAction;
  /** The administrator who acted. */
  readonly actorId: string;
  /** The administrator it was done to. */
  readonly administratorId: string;
  /** The names of the fields that changed, never their values. */
  readonly changedFields: readonly string[];
}

/**
 * @function recordAdministratorAction
 * @description Writes the audit record of what an administrator did to another: the acting
 *   administrator as the actor, the other as the resource, and the names of the changed fields as
 *   the only detail, never a value, a password, a hash or a token. The callers write it inside the
 *   transaction of the change it records, so a failed audit write rolls that change back.
 * @param auditLog - The audit log to write to
 * @param record - What was done, by whom, to whom and to which fields
 * @returns `ok` once the record is written; INTERNAL_ERROR carrying the original error when the
 *   audit log raises
 */
export async function recordAdministratorAction(
  auditLog: AdministratorAuditLog,
  record: AdministratorActionRecord
): Promise<Result<void, UseCaseError>> {
  try {
    await auditLog.create({
      action: record.action,
      actorType: AUDIT_ACTOR_TYPE.ADMIN,
      userId: record.actorId,
      resource: AUDITED_RESOURCE,
      resourceId: record.administratorId,
      details: { changedFields: [...record.changedFields] },
      success: true,
    });
    return ok(undefined);
  } catch (error: unknown) {
    return err(UseCaseError.of(COMMON_ERRORS.INTERNAL_ERROR, { cause: asCause(error) }));
  }
}

/**
 * @function findManagedAdministrator
 * @description Reads the administrator an action is about.
 * @param administrators - The administrators' repository
 * @param id - The administrator's id
 * @returns The administrator; NOT_FOUND when none has the id; ADMINISTRATOR_READ_FAILED carrying
 *   the original error when the repository raises
 */
export async function findManagedAdministrator(
  administrators: Pick<ManagedAdministratorRepository, "findById">,
  id: string
): Promise<Result<AdminUserDto, UseCaseError>> {
  try {
    const found = await administrators.findById(id);
    return found.ok ? found : err(UseCaseError.of(COMMON_ERRORS.NOT_FOUND));
  } catch (error: unknown) {
    return err(UseCaseError.of(AUTH_ERRORS.ADMINISTRATOR_READ_FAILED, { cause: asCause(error) }));
  }
}

/**
 * @function resolveAdministratorRole
 * @description Resolves the role an administrator is to hold. No role is assumed in place of one
 *   that does not resolve.
 * @param roles - The roles' repository
 * @param name - The role's name
 * @returns The role; VALIDATION_FAILED when no role has the name
 */
export async function resolveAdministratorRole(
  roles: AdministratorRoleLookup,
  name: string
): Promise<Result<RoleDto, UseCaseError>> {
  const role = await roles.findByName(name);
  return role === null ? err(UseCaseError.of(COMMON_ERRORS.VALIDATION_FAILED)) : ok(role);
}

/**
 * @function runManagementTransaction
 * @description Runs a change and its audit record in one transaction, which an `err` or a raise
 *   rolls back.
 * @param unitOfWork - The Unit of Work that opens the transaction
 * @param work - The reads and writes, returning their outcome
 * @returns The outcome of the work; an error of the internal category carrying the original error
 *   when the work or the transaction itself raises
 */
export function runManagementTransaction<T>(
  unitOfWork: UnitOfWork,
  work: () => Promise<Result<T, UseCaseError>>
): Promise<Result<T, UseCaseError>> {
  return runInTransaction(unitOfWork, work, (cause) =>
    UseCaseError.of(COMMON_ERRORS.INTERNAL_ERROR, { cause })
  );
}
