/**
 * @file ReactivateAdministratorUseCase.ts
 * @description Reactivates an administrator at another administrator's request. In one transaction
 *   it reactivates the administrator and writes the audit record that names who did it. The
 *   sessions the deactivation closed stay closed.
 * @layer application
 */

import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError } from "@core/application/UseCase.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import {
  ADMINISTRATOR_ACTIONS,
  findManagedAdministrator,
  recordAdministratorAction,
  runManagementTransaction,
  type AdministratorAuditLog,
  type ManagedAdministratorRepository,
} from "./administratorManagement.js";

/** The administrator to reactivate, and the administrator who does it. */
export interface ReactivateAdministratorInput {
  /** The administrator who acts. */
  readonly actorId: string;
  readonly administratorId: string;
}

/** The operations of the administrators' repository a reactivation calls. */
export type ReactivateAdministratorRepository = Pick<
  ManagedAdministratorRepository,
  "findById" | "update"
>;

/**
 * @class ReactivateAdministratorUseCase
 * @description Reactivates an administrator and records who did it, both or neither. The Unit of
 *   Work is required: outside a transaction a failed audit write would leave the reactivation
 *   behind.
 */
export class ReactivateAdministratorUseCase implements UseCase<
  ReactivateAdministratorInput,
  AdminUserDto,
  UseCaseError
> {
  constructor(
    private readonly administrators: ReactivateAdministratorRepository,
    private readonly auditLog: AdministratorAuditLog,
    private readonly unitOfWork: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Checks, reactivates and records inside one transaction.
   * @param input - The administrator to reactivate and who does it
   * @returns The administrator as reactivated; NOT_FOUND when none has the id; CONFLICT when it is
   *   already active; an error of the internal category carrying the original error when a
   *   repository, the audit log or the transaction fails
   */
  execute(input: ReactivateAdministratorInput): Promise<Result<AdminUserDto, UseCaseError>> {
    return runManagementTransaction(this.unitOfWork, () => this.reactivateWithinTransaction(input));
  }

  private async reactivateWithinTransaction({
    actorId,
    administratorId,
  }: ReactivateAdministratorInput): Promise<Result<AdminUserDto, UseCaseError>> {
    const found = await findManagedAdministrator(this.administrators, administratorId);
    if (!found.ok) {
      return found;
    }
    if (found.value.isActive) {
      return err(UseCaseError.of(COMMON_ERRORS.CONFLICT));
    }
    const reactivated = await this.administrators.update(administratorId, { isActive: true });
    const recorded = await recordAdministratorAction(this.auditLog, {
      action: ADMINISTRATOR_ACTIONS.REACTIVATED,
      actorId,
      administratorId,
      changedFields: ["isActive"],
    });
    return recorded.ok ? ok(reactivated) : recorded;
  }
}
