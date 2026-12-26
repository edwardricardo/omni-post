/**
 * @file SubscriptionManagementService.ts
 * @description Lists the provider-based subscriptions and validates an account's subscription limits.
 * @layer application
 */
import { ok, err, type Result } from "@shared/types";
import type { AccountSubscriptionQueryRepository } from "@core/domain/repositories/AccountSubscriptionQueryRepository.js";
import type { ProjectQueryRepositoryPort } from "@core/domain/repositories/ProjectQueryRepository.js";
import { UseCaseError, USE_CASE_ERRORS } from "@core/application/UseCase.js";

export class SubscriptionManagementService {
  constructor(
    private readonly subscriptionQueryRepo: AccountSubscriptionQueryRepository,
    private readonly projectQueryRepo: ProjectQueryRepositoryPort
  ) {}

  /**
   * @method listProviderSubscriptions
   * @description Returns a paginated list of provider-based subscriptions with optional status, plan type, and search filters.
   * @param filters - Optional filters for status, plan type (bundle/custom), and text search
   * @param page - Page number (defaults to 1)
   * @param limit - Results per page (defaults to 50)
   * @returns Paginated subscription list with total count
   */
  async listProviderSubscriptions(
    filters: { status?: string; planType?: "bundle" | "custom"; search?: string } = {},
    page = 1,
    limit = 50
  ) {
    const { subscriptions, total } = await this.subscriptionQueryRepo.list(filters, page, limit);
    return { subscriptions, total, page, limit };
  }

  /**
   * @method validateSubscriptionLimits
   * @description Checks whether an account can perform a given operation based on its
   *   AccountSubscription limits (maxProjects from DB, inline defaults for team/storage).
   * @param accountId - The account ID to validate
   * @param operation - The operation type to check (CREATE_PROJECT, ADD_TEAM_MEMBER, UPLOAD_MEDIA)
   * @param amount - Number of units the operation would consume (defaults to 1)
   * @returns Result with allowed status, limit, current usage, and remaining capacity
   */
  async validateSubscriptionLimits(
    accountId: string,
    operation: "CREATE_PROJECT" | "ADD_TEAM_MEMBER" | "UPLOAD_MEDIA",
    amount = 1
  ): Promise<
    Result<{ allowed: boolean; limit: number; current: number; remaining: number }, UseCaseError>
  > {
    try {
      const maxProjects = await this.subscriptionQueryRepo.getMaxProjects(accountId);

      if (maxProjects === null) {
        return err(new UseCaseError(`Account not found: ${accountId}`, USE_CASE_ERRORS.NOT_FOUND));
      }

      switch (operation) {
        case "CREATE_PROJECT": {
          const currentProjects = await this.projectQueryRepo.countByAccountId(accountId);
          const remaining = Math.max(0, maxProjects - currentProjects);
          return ok({
            allowed: remaining >= amount,
            limit: maxProjects,
            current: currentProjects,
            remaining,
          });
        }
        case "ADD_TEAM_MEMBER": {
          const currentMembers = await this.projectQueryRepo.countByAccountId(accountId);
          const teamLimit = maxProjects * 5;
          const remaining = Math.max(0, teamLimit - currentMembers);
          return ok({
            allowed: remaining >= amount,
            limit: teamLimit,
            current: currentMembers,
            remaining,
          });
        }
        case "UPLOAD_MEDIA": {
          const mediaCounts = await this.projectQueryRepo.getMediaCountsByAccount(accountId);
          const AVG_SIZE_MB: Record<string, number> = { image: 2, gif: 2, video: 20 };
          let totalMB = 0;
          for (const group of mediaCounts) {
            totalMB += group.count * (AVG_SIZE_MB[group.type] ?? 2);
          }
          const storageUsedGB = Math.round((totalMB / 1024) * 100) / 100;
          const storageLimit = maxProjects * 10;
          const remaining = Math.max(0, storageLimit - storageUsedGB);
          return ok({
            allowed: remaining >= amount,
            limit: storageLimit,
            current: storageUsedGB,
            remaining,
          });
        }
        default:
          return ok({ allowed: true, limit: 0, current: 0, remaining: 0 });
      }
    } catch (error) {
      return err(
        new UseCaseError(
          "Failed to validate subscription limits",
          USE_CASE_ERRORS.INTERNAL_ERROR,
          error instanceof Error ? error : undefined
        )
      );
    }
  }
}
