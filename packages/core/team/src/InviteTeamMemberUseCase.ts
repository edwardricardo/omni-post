/**
 * @file InviteTeamMemberUseCase.ts
 * @description Application use case for inviting a new team member to an
 *   account. Creates a CustomerUser stub with an active inviteToken, resolves
 *   the requested role (default MEMBER) from the CustomerRole catalog, and
 *   persists. The invitee completes the stub on accept.
 * @layer application
 */

import { randomUUID } from "node:crypto";
import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError, USE_CASE_ERRORS } from "@core/application/UseCase.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { CustomerRoleRepository } from "@core/domain/repositories/CustomerRoleRepository.js";
import { CustomerUser } from "@core/domain/entities/CustomerUser.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { TeamInvitationMailer } from "@core/domain/repositories/TeamInvitationMailer.js";
import type { PlatformCredentialReader } from "@core/domain/repositories/PlatformCredentialReader.js";

/**
 * Input DTO for inviting a team member
 */
export interface InviteTeamMemberInput {
  accountId: string;
  email: string;
  /** Display name; split into firstName + lastName on the first whitespace. */
  name: string;
  /** Role name (MANAGER / MEMBER / VIEWER). Defaults to MEMBER; OWNER is refused. */
  role?: string;
  /** CustomerUser.id of the inviter, stored on the invitee and read for the e-mail's name. */
  invitedBy?: string;
}

/**
 * @class InviteTeamMemberUseCase
 * @description Creates a CustomerUser stub (passwordHash="" + active inviteToken)
 *   for the invitee. The invitee sets a real password on acceptance.
 */
export class InviteTeamMemberUseCase implements UseCase<
  InviteTeamMemberInput,
  string,
  UseCaseError
> {
  constructor(
    private readonly customerUserRepo: CustomerUserRepository,
    private readonly customerRoleRepo: CustomerRoleRepository,
    private readonly unitOfWork?: UnitOfWork,
    private readonly mailer?: TeamInvitationMailer,
    private readonly credentialService?: PlatformCredentialReader
  ) {}

  /**
   * @method execute
   * @description Creates the invitee's stub in the account and sends the invitation e-mail
   *   once the stub is stored.
   * @param input - The account, the invitee's address and name, the role and the inviter
   * @returns The new member's id; CONFLICT when the address already belongs to a member,
   *   VALIDATION_FAILED when the role is unknown or the owner's or the data is invalid,
   *   INTERNAL_ERROR when the write fails
   */
  async execute(input: InviteTeamMemberInput): Promise<Result<string, UseCaseError>> {
    // Duplicate guard: a CustomerUser with this email already exists in the account.
    const existingResult = await this.customerUserRepo.findByEmail(input.email, input.accountId);
    if (existingResult.ok) {
      return err(
        new UseCaseError(
          `Member with email "${input.email}" already exists in this account`,
          USE_CASE_ERRORS.CONFLICT
        )
      );
    }

    // Resolve role snapshot (default MEMBER).
    const roleName = input.role ?? "MEMBER";
    const roleResult = await this.customerRoleRepo.getSnapshotByName(roleName);
    if (!roleResult.ok) {
      return err(
        new UseCaseError(`Role not found: ${roleName}`, USE_CASE_ERRORS.VALIDATION_FAILED)
      );
    }
    const role = roleResult.value;

    // Split display name into first + last on first whitespace.
    const trimmedName = input.name.trim();
    const [firstName, ...rest] = trimmedName.split(/\s+/);
    const lastName = rest.join(" ") || "—";

    const inviteToken = randomUUID();
    const inviteTokenExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const createResult = CustomerUser.create({
      id: randomUUID(),
      accountId: input.accountId,
      email: input.email,
      passwordHash: "", // stub — set when the invitee accepts the invitation
      firstName: firstName ?? input.email.split("@")[0]!,
      lastName,
      roleId: role.roleId,
      roleName: role.roleName,
      roleLevel: role.roleLevel,
      permissions: role.permissions,
      ...(input.invitedBy !== undefined && { invitedBy: input.invitedBy }),
      inviteToken,
      inviteTokenExpiry,
    });

    if (!createResult.ok) {
      return err(
        new UseCaseError(
          createResult.error.message,
          USE_CASE_ERRORS.VALIDATION_FAILED,
          createResult.error
        )
      );
    }

    const member = createResult.value;

    // Nobody in the account outranks an owner, so one created here could never be demoted
    // or removed again.
    if (member.isOwner) {
      return err(UseCaseError.of(COMMON_ERRORS.VALIDATION_FAILED));
    }

    const doWork = async (): Promise<Result<string, UseCaseError>> => {
      // Creation, not an upsert. The invitation always meant to create a row —
      // the id above is a fresh `randomUUID`, so the upsert this replaces could
      // only ever take its create branch — and saying so lets the database's own
      // unique constraint answer the duplicate the pre-flight lookup raced past,
      // instead of that collision surfacing as an unexplained internal failure.
      // The credential is the explicit `""` stub: the invitee has none until
      // they accept, and passing it rather than reading it off the entity is
      // what makes forgetting it a compile error.
      const createResult = await this.customerUserRepo.create(member, "");
      if (!createResult.ok) {
        if (createResult.error === "EMAIL_EXISTS") {
          return err(
            new UseCaseError(
              `Member with email "${input.email}" already exists in this account`,
              USE_CASE_ERRORS.CONFLICT
            )
          );
        }
        return err(new UseCaseError("Failed to save team member", USE_CASE_ERRORS.INTERNAL_ERROR));
      }
      return ok(member.id);
    };

    try {
      let result: Result<string, UseCaseError>;
      if (this.unitOfWork) {
        result = ok(member.id);
        await this.unitOfWork.executeInTransaction(async () => {
          result = await doWork();
        });
      } else {
        result = await doWork();
      }

      // Delivery failures are surfaced by the email adapter's own logging;
      // they must never roll back a committed invitation.
      if (result.ok && this.mailer) {
        this.sendInvitationEmail(input, inviteToken, roleName).catch(() => {});
      }

      return result;
    } catch (error: unknown) {
      return err(
        new UseCaseError(
          "Failed to save team member",
          USE_CASE_ERRORS.INTERNAL_ERROR,
          error instanceof Error ? error : undefined
        )
      );
    }
  }

  private async sendInvitationEmail(
    input: InviteTeamMemberInput,
    inviteToken: string,
    roleName: string
  ): Promise<void> {
    if (!this.mailer) return;

    let baseUrl = "https://app.omnipost.io";
    if (this.credentialService) {
      const platformResult = await this.credentialService.getPlatformCredentials();
      if (platformResult.ok) {
        baseUrl = platformResult.value.baseUrl || baseUrl;
      }
    }

    const inviter =
      input.invitedBy === undefined
        ? undefined
        : await this.customerUserRepo.findById(input.invitedBy);

    await this.mailer.sendTeamInvitation(input.email, {
      inviterName: inviter?.ok ? inviter.value.fullName : "An admin",
      accountName: input.accountId,
      role: roleName,
      acceptUrl: `${baseUrl}/accept-invitation?token=${inviteToken}`,
    });
  }
}
