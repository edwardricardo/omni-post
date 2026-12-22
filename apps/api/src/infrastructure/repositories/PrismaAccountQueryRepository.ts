/**
 * @file PrismaAccountQueryRepository.ts
 * @description Prisma adapter implementing AccountQueryRepositoryPort (read-side).
 *              Receives PrismaClient via constructor injection. Serves billing
 *              services with flat DTOs and relation-loaded account queries.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import { type Result, ok, err } from "@shared/types";
import type {
  AccountQueryRepositoryPort,
  AccountWithProjects,
  TrialStatsCounts,
} from "@core/domain/repositories/AccountQueryRepository.js";
import type { AccountDto } from "@core/domain/repositories/ReadModelDtos.js";

/**
 * PrismaAccountQueryRepository — implements AccountQueryRepositoryPort.
 *
 * Receives PrismaClient via constructor injection (DI container).
 *
 * @example
 * const repo = new PrismaAccountQueryRepository(prisma);
 * const result = await repo.findWithProjects("account-id");
 */
export class PrismaAccountQueryRepository implements AccountQueryRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method findWithProjects
   * @description Find an account with its projects relation.
   *
   *   Excludes soft-deleted accounts (`deletedAt: null`): a soft-deleted account is
   *   deleted, not suspended — suspension is a subscription-status flag, deletion is
   *   `deletedAt`. Uses findFirst (not findUnique) because `deletedAt` is not a unique
   *   column and cannot be added to a findUnique where.
   * @param accountId - The account's id
   * @returns The account with its projects, or NOT_FOUND
   */
  async findWithProjects(accountId: string): Promise<Result<AccountWithProjects, "NOT_FOUND">> {
    const account = await this.prisma.account.findFirst({
      where: { id: accountId, deletedAt: null },
      include: { projects: true },
    });

    if (!account) return err("NOT_FOUND");
    // Prisma SubscriptionTier enum values are identical string literals at runtime — safe cast.
    return ok(account as unknown as AccountWithProjects);
  }

  /**
   * @method findById
   * @description Find a single account by ID without loading the projects relation.
   *
   *   Lighter than findWithProjects — use when only the base Account row is needed
   *   (e.g., audit logging in suspendSubscription).
   * @param accountId - The account's id
   * @returns The account, or NOT_FOUND
   */
  async findById(accountId: string): Promise<Result<AccountDto, "NOT_FOUND">> {
    const account = await this.prisma.account.findFirst({
      where: { id: accountId, deletedAt: null },
    });

    if (!account) return err("NOT_FOUND");
    return ok(account as unknown as AccountDto);
  }

  /**
   * @method findExpiringTrials
   * @description Return on-trial accounts whose trial end date is in [now, until], with
   *   projects loaded, ordered by trial end date ascending.
   * @param now - The start of the window, inclusive
   * @param until - The end of the window, inclusive
   * @returns The accounts, soonest trial end first
   */
  async findExpiringTrials(now: Date, until: Date): Promise<AccountWithProjects[]> {
    const rows = await this.prisma.account.findMany({
      where: {
        deletedAt: null,
        isOnTrial: true,
        trialEndDate: { gte: now, lte: until },
      },
      include: { projects: true },
      orderBy: { trialEndDate: "asc" },
    });
    return rows as unknown as AccountWithProjects[];
  }

  /**
   * @method findAutoRenewableExpired
   * @description Return on-trial, auto-renewing accounts whose trial has expired
   *   (trialEndDate <= now), with projects loaded.
   * @param now - The instant the check is made at
   * @returns The accounts whose trial ended and renew automatically
   */
  async findAutoRenewableExpired(now: Date): Promise<AccountWithProjects[]> {
    const rows = await this.prisma.account.findMany({
      where: {
        deletedAt: null,
        isOnTrial: true,
        autoRenewal: true,
        trialEndDate: { lte: now },
      },
      include: { projects: true },
    });
    return rows as unknown as AccountWithProjects[];
  }

  /**
   * @method getTrialStatsCounts
   * @description Return aggregate trial counts for the admin trial-statistics view.
   * @returns The total, active, expired, converted and started-this-month counts
   */
  async getTrialStatsCounts(): Promise<TrialStatsCounts> {
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const [totalTrials, activeTrials, expiredTrials, converted, startedThisMonth] =
      await Promise.all([
        this.prisma.account.count({ where: { deletedAt: null, isOnTrial: true } }),
        this.prisma.account.count({
          where: { deletedAt: null, isOnTrial: true, trialEndDate: { gte: now } },
        }),
        this.prisma.account.count({
          where: { deletedAt: null, isOnTrial: true, trialEndDate: { lt: now } },
        }),
        this.prisma.account.count({
          where: { deletedAt: null, isOnTrial: false, trialEndDate: { not: null } },
        }),
        this.prisma.account.count({
          where: { deletedAt: null, trialStartDate: { gte: thirtyDaysAgo } },
        }),
      ]);

    return { totalTrials, activeTrials, expiredTrials, converted, startedThisMonth };
  }

  /**
   * @method setSsoEnabled
   * @description Toggle SSO enabled flag and provider on an account.
   *
   *   Maps Prisma P2025 (record not found) to err("NOT_FOUND").
   * @param accountId - The account's id
   * @param enabled - Whether SSO is on
   * @param ssoProvider - The SSO provider, left unchanged when absent
   * @returns Ok, or NOT_FOUND when no account has that id
   */
  async setSsoEnabled(
    accountId: string,
    enabled: boolean,
    ssoProvider?: "NONE" | "SAML" | "OIDC"
  ): Promise<Result<void, "NOT_FOUND">> {
    try {
      const data: Record<string, unknown> = { ssoEnabled: enabled };
      if (ssoProvider !== undefined) {
        data.ssoProvider = ssoProvider;
      }
      await this.prisma.account.update({
        where: { id: accountId },
        data,
      });
      return ok(undefined);
    } catch (error: unknown) {
      if (
        typeof error === "object" &&
        error !== null &&
        "code" in error &&
        (error as { code: string }).code === "P2025"
      ) {
        return err("NOT_FOUND");
      }
      throw error;
    }
  }
}
