/**
 * @file DeactivateAdministratorUseCase.ts
 * @description Deactivates an administrator at another administrator's request. In one transaction
 *   it refuses the last active super administrator, deactivates the administrator, closes every
 *   open session it has and writes the audit record that names who did it. The sessions are closed
 *   as a sign-out closes one: their rows stay, marked as ended with the reason.
 * @layer application
 */

import { AUTH_ERRORS, COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError } from "@core/application/UseCase.js";
import { ADMIN_SESSION_REVOKE_REASONS } from "@core/domain/repositories/AdminSessionRepository.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import {
  ADMINISTRATOR_ACTIONS,
  findManagedAdministrator,
  recordAdministratorAction,
  runManagementTransaction,
  type AdministratorAuditLog,
  type AdministratorRoleLookup,
  type AdministratorSessionCloser,
  type ManagedAdministratorRepository,
} from "./administratorManagement.js";
import { asCause } from "./singleUsePassword.js";

/** The role that at least one active administrator must always hold. */
const SUPER_ADMIN_ROLE_NAME = "SUPER_ADMIN";

/** The administrator to deactivate, and the administrator who does it. */
export interface DeactivateAdministratorInput {
  /** The administrator who acts. */
  readonly actorId: string;
  readonly administratorId: string;
}

/** The operations of the administrators' repository a deactivation calls. */
export type DeactivateAdministratorRepository = Pick<
  ManagedAdministratorRepository,
  "findById" | "findByRoleId" | "update"
>;

/**
 * @class DeactivateAdministratorUseCase
 * @description Deactivates an administrator, closes its sessions and records who did it, all or
 *   nothing. The Unit of Work is required: outside a transaction a failure would leave an inactive
 *   administrator with open sessions, or a deactivation no record names.
 */
export class DeactivateAdministratorUseCase implements UseCase<
  DeactivateAdministratorInput,
  AdminUserDto,
  UseCaseError
> {
  constructor(
    private readonly administrators: DeactivateAdministratorRepository,
    private readonly roles: AdministratorRoleLookup,
    private readonly sessions: AdministratorSessionCloser,
    private readonly auditLog: AdministratorAuditLog,
    private readonly unitOfWork: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Checks, deactivates, closes the sessions and records inside one transaction.
   * @param input - The administrator to deactivate and who does it
   * @returns The administrator as deactivated; NOT_FOUND when none has the id; CONFLICT when it is
   *   already inactive; FORBIDDEN when it is the last active super administrator; an error of the
   *   internal category carrying the original error when a repository, the audit log or the
   *   transaction fails
   */
  execute(input: DeactivateAdministratorInput): Promise<Result<AdminUserDto, UseCaseError>> {
    return runManagementTransaction(this.unitOfWork, () => this.deactivateWithinTransaction(input));
  }

  private async deactivateWithinTransaction({
    actorId,
    administratorId,
  }: DeactivateAdministratorInput): Promise<Result<AdminUserDto, UseCaseError>> {
    const found = await findManagedAdministrator(this.administrators, administratorId);
    if (!found.ok) {
      return found;
    }
    if (!found.value.isActive) {
      return err(UseCaseError.of(COMMON_ERRORS.CONFLICT));
    }
    if (await this.isLastActiveSuperAdministrator(found.value)) {
      return err(UseCaseError.of(COMMON_ERRORS.FORBIDDEN));
    }
    const deactivated = await this.administrators.update(administratorId, { isActive: false });
    const closed = await this.closeSessions(administratorId);
    if (!closed.ok) {
      return closed;
    }
    const recorded = await recordAdministratorAction(this.auditLog, {
      action: ADMINISTRATOR_ACTIONS.DEACTIVATED,
      actorId,
      administratorId,
      changedFields: ["isActive"],
    });
    return recorded.ok ? ok(deactivated) : recorded;
  }

  private async isLastActiveSuperAdministrator(administrator: AdminUserDto): Promise<boolean> {
    if (administrator.role !== SUPER_ADMIN_ROLE_NAME) {
      return false;
    }
    const role = await this.roles.findByName(SUPER_ADMIN_ROLE_NAME);
    const holders = role === null ? [] : await this.administrators.findByRoleId(role.id);
    return holders.filter((holder) => holder.isActive).length <= 1;
  }

  /** Closes the administrator's open sessions; the port signals a failure by raising. */
  private async closeSessions(administratorId: string): Promise<Result<void, UseCaseError>> {
    try {
      await this.sessions.revokeAllForUser(
        administratorId,
        ADMIN_SESSION_REVOKE_REASONS.ACCOUNT_SUSPENDED
      );
      return ok(undefined);
    } catch (error: unknown) {
      return err(
        UseCaseError.of(AUTH_ERRORS.ADMINISTRATOR_SESSIONS_REVOKE_FAILED, { cause: asCause(error) })
      );
    }
  }
}
