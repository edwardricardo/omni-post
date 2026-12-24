/**
 * @file RemoveTeamMemberUseCase.ts
 * @description Application use case for deactivating a team member.
 *   Loads the CustomerUser, calls deactivate(), and persists the updated entity.
 * @layer application
 */

import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError, USE_CASE_ERRORS } from "@core/application/UseCase.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";

/**
 * Input DTO for removing (deactivating) a team member
 */
export interface RemoveTeamMemberInput {
  memberId: string;
  changerMemberId: string;
}

/**
 * @class RemoveTeamMemberUseCase
 * @description Deactivates a team member (CustomerUser) in the name of another. The domain
 *   entity refuses an OWNER, and a remover whose role does not outrank the member's.
 */
export class RemoveTeamMemberUseCase implements UseCase<RemoveTeamMemberInput, void, UseCaseError> {
  constructor(
    private readonly customerUserRepo: CustomerUserRepository,
    private readonly unitOfWork?: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Loads the member and the remover, deactivates through the domain entity, and
   *   persists.
   * @param input - The member to remove and the member who removes it
   * @returns Ok; VALIDATION_FAILED for a blank id, NOT_FOUND when either is no member,
   *   FORBIDDEN when the entity refuses, INTERNAL_ERROR when the write fails
   */
  async execute(input: RemoveTeamMemberInput): Promise<Result<void, UseCaseError>> {
    if (!input.memberId || input.memberId.trim().length === 0) {
      return err(
        new UseCaseError(`Invalid member ID: ${input.memberId}`, USE_CASE_ERRORS.VALIDATION_FAILED)
      );
    }

    if (!input.changerMemberId || input.changerMemberId.trim().length === 0) {
      return err(UseCaseError.of(COMMON_ERRORS.VALIDATION_FAILED));
    }

    const memberResult = await this.customerUserRepo.findById(input.memberId);
    if (!memberResult.ok) {
      return err(
        new UseCaseError(`Team member not found: ${input.memberId}`, USE_CASE_ERRORS.NOT_FOUND)
      );
    }

    const changerResult = await this.customerUserRepo.findById(input.changerMemberId);
    if (!changerResult.ok) {
      return err(UseCaseError.of(COMMON_ERRORS.NOT_FOUND));
    }

    const deactivateResult = memberResult.value.deactivate(changerResult.value.roleLevel);
    if (!deactivateResult.ok) {
      return err(new UseCaseError(deactivateResult.error.message, USE_CASE_ERRORS.FORBIDDEN));
    }

    const doWork = async (): Promise<Result<void, UseCaseError>> => {
      // The entity's own `deactivate()` above is what refuses to remove an
      // account owner; it is no longer what supplies the write's contents. One
      // column moves — the active flag — so removing a member can no longer
      // carry the rest of a row that was read before the decision was made.
      //
      // Both write failures answer INTERNAL_ERROR, exactly as the whole-entity
      // write did: `USER_NOT_FOUND` here means the row vanished between the
      // read and the write, and promoting that race to the route's 404 would
      // change what this endpoint answers for a case no task in this change
      // asked to redefine.
      const writeResult = await this.customerUserRepo.deactivate(memberResult.value.id);
      if (!writeResult.ok) {
        return err(
          new UseCaseError("Failed to save deactivated member", USE_CASE_ERRORS.INTERNAL_ERROR)
        );
      }
      return ok(undefined);
    };

    try {
      if (this.unitOfWork) {
        let result: Result<void, UseCaseError> = ok(undefined);
        await this.unitOfWork.executeInTransaction(async () => {
          result = await doWork();
        });
        return result;
      }
      return await doWork();
    } catch (error: unknown) {
      return err(
        new UseCaseError(
          "Failed to save deactivated member",
          USE_CASE_ERRORS.INTERNAL_ERROR,
          error instanceof Error ? error : undefined
        )
      );
    }
  }
}
