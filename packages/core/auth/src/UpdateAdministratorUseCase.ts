/**
 * @file UpdateAdministratorUseCase.ts
 * @description Edits an administrator at another administrator's request. In one transaction it
 *   refuses an e-mail another administrator holds and a role name that does not resolve, writes the
 *   edit and writes the audit record that names who made it and which fields changed. Who may
 *   change a role is decided by the caller, which knows the acting administrator's own role.
 * @layer application
 */

import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError } from "@core/application/UseCase.js";
import type { AdminUserUpdate } from "@core/domain/repositories/AdminUserRepository.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import {
  ADMINISTRATOR_ACTIONS,
  findManagedAdministrator,
  recordAdministratorAction,
  resolveAdministratorRole,
  runManagementTransaction,
  type AdministratorAuditLog,
  type AdministratorRoleLookup,
  type ManagedAdministratorRepository,
} from "./administratorManagement.js";

/** The fields an administrator can edit, in the order the audit record names them. */
const EDITABLE_FIELDS = ["name", "email", "role", "department", "team", "avatarUrl"] as const;

/** The fields to change; an absent one is left as it is, and `null` clears one that allows it. */
export interface AdministratorChanges {
  readonly name?: string;
  readonly email?: string;
  /** The name of the role the administrator is to hold. */
  readonly role?: string;
  readonly department?: string | null;
  readonly team?: string | null;
  readonly avatarUrl?: string | null;
}

/** The administrator to edit, the changes, and the administrator who makes them. */
export interface UpdateAdministratorInput {
  /** The administrator who acts. */
  readonly actorId: string;
  readonly administratorId: string;
  readonly changes: AdministratorChanges;
}

/** The operations of the administrators' repository an edit calls. */
export type UpdateAdministratorRepository = Pick<
  ManagedAdministratorRepository,
  "findById" | "findByEmail" | "update"
>;

/** The editable fields whose value differs between the administrator before and after the edit. */
function changedFieldsOf(before: AdminUserDto, after: AdminUserDto): readonly string[] {
  return EDITABLE_FIELDS.filter((field) => before[field] !== after[field]);
}

/**
 * @class UpdateAdministratorUseCase
 * @description Edits an administrator and records who did it, both or neither. The Unit of Work is
 *   required: outside a transaction a failed audit write would leave the edit behind.
 */
export class UpdateAdministratorUseCase implements UseCase<
  UpdateAdministratorInput,
  AdminUserDto,
  UseCaseError
> {
  constructor(
    private readonly administrators: UpdateAdministratorRepository,
    private readonly roles: AdministratorRoleLookup,
    private readonly auditLog: AdministratorAuditLog,
    private readonly unitOfWork: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Checks, edits and records inside one transaction.
   * @param input - The administrator to edit, the changes and who makes them
   * @returns The administrator as edited; NOT_FOUND when none has the id; CONFLICT when another
   *   administrator holds the e-mail; VALIDATION_FAILED when no role has the name; an error of the
   *   internal category carrying the original error when a repository, the audit log or the
   *   transaction fails
   */
  execute(input: UpdateAdministratorInput): Promise<Result<AdminUserDto, UseCaseError>> {
    return runManagementTransaction(this.unitOfWork, () => this.updateWithinTransaction(input));
  }

  private async updateWithinTransaction({
    actorId,
    administratorId,
    changes,
  }: UpdateAdministratorInput): Promise<Result<AdminUserDto, UseCaseError>> {
    const found = await findManagedAdministrator(this.administrators, administratorId);
    if (!found.ok) {
      return found;
    }
    const fields = await this.resolveFields(administratorId, changes);
    if (!fields.ok) {
      return fields;
    }
    const updated = await this.administrators.update(administratorId, fields.value);
    const recorded = await recordAdministratorAction(this.auditLog, {
      action: ADMINISTRATOR_ACTIONS.UPDATED,
      actorId,
      administratorId,
      changedFields: changedFieldsOf(found.value, updated),
    });
    return recorded.ok ? ok(updated) : recorded;
  }

  /** The changes as the repository takes them, once the e-mail is free and the role resolves. */
  private async resolveFields(
    administratorId: string,
    { role: roleName, ...fields }: AdministratorChanges
  ): Promise<Result<AdminUserUpdate, UseCaseError>> {
    if (fields.email !== undefined) {
      const holder = await this.administrators.findByEmail(fields.email);
      if (holder.ok && holder.value.id !== administratorId) {
        return err(UseCaseError.of(COMMON_ERRORS.CONFLICT));
      }
    }
    if (roleName === undefined) {
      return ok(fields);
    }
    const role = await resolveAdministratorRole(this.roles, roleName);
    return role.ok ? ok({ ...fields, roleId: role.value.id }) : role;
  }
}
