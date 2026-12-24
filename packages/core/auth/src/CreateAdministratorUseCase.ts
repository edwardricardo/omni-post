/**
 * @file CreateAdministratorUseCase.ts
 * @description Creates an administrator at another administrator's request. In one transaction it
 *   refuses an e-mail in use and a role name that does not resolve, creates the administrator and
 *   writes the audit record that names who created it. The administrator must change the password
 *   at the first sign-in, whether the password was generated or chosen by the one who acted, since
 *   someone else saw it. The password leaves the use case once, in its output.
 * @layer application
 */

import { AUTH_ERRORS, COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError } from "@core/application/UseCase.js";
import type { AdminUserCreateInput } from "@core/domain/repositories/AdminUserRepository.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { SingleUsePasswordGenerator } from "@ports/core";
import {
  ADMINISTRATOR_ACTIONS,
  recordAdministratorAction,
  resolveAdministratorRole,
  runManagementTransaction,
  type AdministratorAuditLog,
  type AdministratorRoleLookup,
  type ManagedAdministratorRepository,
} from "./administratorManagement.js";
import {
  asCause,
  issueSingleUseCredential,
  type SingleUseCredential,
  type SingleUsePasswordHasher,
} from "./singleUsePassword.js";

/** The fields a creation sets, as its audit record names them; the password is not among them. */
const CREATED_FIELDS = ["email", "name", "role"] as const;

/** The administrator to create, and the administrator who creates it. */
export interface CreateAdministratorInput {
  /** The administrator who acts. */
  readonly actorId: string;
  readonly email: string;
  readonly name: string;
  /** The name of the role the administrator is to hold. */
  readonly role: string;
  /** The temporary password; one is generated when it is absent. */
  readonly password?: string;
}

/** The administrator created, with the temporary password it signs in with. */
export interface CreateAdministratorOutput {
  readonly administrator: AdminUserDto;
  /**
   * The temporary password in plain text, returned this once; the store holds only its hash. The
   * result of this use case must not be logged.
   */
  readonly temporaryPassword: string;
}

/** The operations of the administrators' repository a creation calls. */
export type CreateAdministratorRepository = Pick<
  ManagedAdministratorRepository,
  "findByEmail" | "create"
>;

/**
 * @class CreateAdministratorUseCase
 * @description Creates an administrator and records who did it, both or neither. The Unit of Work
 *   is required: outside a transaction a failed audit write would leave the administrator behind.
 *   The use case takes no logger, and the password appears in no error and no message.
 */
export class CreateAdministratorUseCase implements UseCase<
  CreateAdministratorInput,
  CreateAdministratorOutput,
  UseCaseError
> {
  constructor(
    private readonly administrators: CreateAdministratorRepository,
    private readonly roles: AdministratorRoleLookup,
    private readonly auditLog: AdministratorAuditLog,
    private readonly passwordHasher: SingleUsePasswordHasher,
    private readonly passwordGenerator: SingleUsePasswordGenerator,
    private readonly unitOfWork: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Hashes the given or a generated password outside the transaction, since hashing is
   *   slow by design, then checks, creates and records inside it.
   * @param input - The administrator to create and who creates it
   * @returns The administrator with its temporary password; CONFLICT when the e-mail is in use;
   *   VALIDATION_FAILED when no role has the name; an error of the internal category carrying the
   *   original error when the generator, the hasher, a repository, the audit log or the transaction
   *   fails
   */
  async execute(
    input: CreateAdministratorInput
  ): Promise<Result<CreateAdministratorOutput, UseCaseError>> {
    const { password } = input;
    const credential = await issueSingleUseCredential(
      password === undefined ? this.passwordGenerator : { generate: () => password },
      this.passwordHasher
    );
    if (!credential.ok) {
      return credential;
    }
    return runManagementTransaction(this.unitOfWork, () =>
      this.createWithinTransaction(input, credential.value)
    );
  }

  private async createWithinTransaction(
    input: CreateAdministratorInput,
    credential: SingleUseCredential
  ): Promise<Result<CreateAdministratorOutput, UseCaseError>> {
    const existing = await this.administrators.findByEmail(input.email);
    if (existing.ok) {
      return err(UseCaseError.of(COMMON_ERRORS.CONFLICT));
    }
    const role = await resolveAdministratorRole(this.roles, input.role);
    if (!role.ok) {
      return role;
    }
    const created = await this.createAdministrator({
      email: input.email,
      name: input.name,
      roleId: role.value.id,
      passwordHash: credential.passwordHash,
      mustChangePassword: true,
    });
    if (!created.ok) {
      return created;
    }
    const recorded = await recordAdministratorAction(this.auditLog, {
      action: ADMINISTRATOR_ACTIONS.CREATED,
      actorId: input.actorId,
      administratorId: created.value.id,
      changedFields: CREATED_FIELDS,
    });
    if (!recorded.ok) {
      return recorded;
    }
    return ok({ administrator: created.value, temporaryPassword: credential.password });
  }

  /** Creates the administrator; the port signals a failure by raising. */
  private async createAdministrator(
    fields: AdminUserCreateInput
  ): Promise<Result<AdminUserDto, UseCaseError>> {
    try {
      return ok(await this.administrators.create(fields));
    } catch (error: unknown) {
      return err(
        UseCaseError.of(AUTH_ERRORS.ADMINISTRATOR_CREATE_FAILED, { cause: asCause(error) })
      );
    }
  }
}
