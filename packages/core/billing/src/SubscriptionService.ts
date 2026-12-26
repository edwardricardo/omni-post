/**
 * @file SubscriptionService.ts
 * @description Unified facade over the subscription plan, management, trial and
 *              statistics services. Receives each collaborator by
 *              constructor injection so the composition root owns their wiring.
 * @layer application
 */

import type { Result } from "@shared/types";
import type { UseCaseError } from "@core/application/UseCase.js";
import type { SubscriptionPlanService } from "./SubscriptionPlanService.js";
import type { SubscriptionManagementService } from "./SubscriptionManagementService.js";
import type { TrialManagementService } from "./TrialManagementService.js";
import type { SubscriptionStatsService } from "./SubscriptionStatsService.js";
import type { AccountTrialResponse, SubscriptionStats, StartTrialRequest } from "./types.js";

/**
 * Combined Subscription Service — a unified interface to all subscription
 * functionality, delegating to the injected domain services.
 */
export class SubscriptionService {
  constructor(
    private readonly plans: SubscriptionPlanService,
    private readonly management: SubscriptionManagementService,
    private readonly trials: TrialManagementService,
    private readonly stats: SubscriptionStatsService
  ) {}

  // Plan operations
  /**
   * @method getAllPlansFromDB
   * @description Fetches the active provider bundles.
   * @returns The active provider bundles, by sort position
   */
  async getAllPlansFromDB() {
    return this.plans.getAllPlansFromDB();
  }

  // Account subscription operations (provider-based)

  /**
   * @method listProviderSubscriptions
   * @description Lists the provider-based subscriptions, one page at a time.
   * @param filters - Status, plan type and text search, each optional
   * @param page - The page number
   * @param limit - Results per page
   * @returns The page of subscriptions with the total count
   */
  async listProviderSubscriptions(
    filters?: { status?: string; planType?: "bundle" | "custom"; search?: string },
    page?: number,
    limit?: number
  ) {
    return this.management.listProviderSubscriptions(filters, page, limit);
  }

  /**
   * @method validateSubscriptionLimits
   * @description Checks whether an account may perform an operation under its subscription's limits.
   * @param accountId - The account's id
   * @param operation - The operation to check
   * @param amount - How many units the operation would consume
   * @returns The verdict with the limit, the current use and what remains, or the error that stopped it
   */
  async validateSubscriptionLimits(
    accountId: string,
    operation: "CREATE_PROJECT" | "ADD_TEAM_MEMBER" | "UPLOAD_MEDIA",
    amount?: number
  ): Promise<
    Result<{ allowed: boolean; limit: number; current: number; remaining: number }, UseCaseError>
  > {
    return this.management.validateSubscriptionLimits(accountId, operation, amount);
  }

  // Trial operations
  /**
   * @method startTrial
   * @description Starts the trial period of an account.
   * @param request - The account and the trial's length
   * @param startedByUserId - The administrator who started it, for the audit entry
   * @returns The account's trial state, or the error that stopped it
   */
  async startTrial(
    request: StartTrialRequest,
    startedByUserId?: string
  ): Promise<Result<AccountTrialResponse, UseCaseError>> {
    return this.trials.startTrial(request, startedByUserId);
  }

  /**
   * @method endTrial
   * @description Ends the trial period of an account.
   * @param accountId - The account's id
   * @param reason - The reason recorded with the change
   * @param endedByUserId - The administrator who ended it, for the audit entry
   * @returns The account's trial state, or the error that stopped it
   */
  async endTrial(
    accountId: string,
    reason: string,
    endedByUserId?: string
  ): Promise<Result<AccountTrialResponse, UseCaseError>> {
    return this.trials.endTrial(accountId, reason, endedByUserId);
  }

  /**
   * @method processAutoRenewals
   * @description Processes the auto-renewals of the accounts whose trial has expired.
   * @param triggeredByUserId - The administrator who triggered the run, or null for the scheduler
   * @returns How many accounts were converted and failed, with the detail of each
   */
  async processAutoRenewals(triggeredByUserId?: string | null): Promise<
    Result<
      {
        processed: number;
        failed: number;
        details: Array<{ accountId: string; status: "success" | "failed"; error?: string }>;
      },
      UseCaseError
    >
  > {
    return this.trials.processAutoRenewals(triggeredByUserId);
  }

  /**
   * @method getExpiringTrials
   * @description Finds the accounts whose trial ends soon.
   * @param daysBeforeExpiration - How many days ahead the trial end may fall
   * @returns The accounts whose trial ends within that many days
   */
  async getExpiringTrials(
    daysBeforeExpiration?: number
  ): Promise<Result<AccountTrialResponse[], UseCaseError>> {
    return this.trials.getExpiringTrials(daysBeforeExpiration);
  }

  /**
   * @method convertTrialToPaid
   * @description Converts the trial of an account into a paid subscription.
   * @param accountId - The account's id
   * @param billingCycle - The billing cycle of the paid subscription
   * @param convertedByUserId - The administrator who converted it, for the audit entry
   * @returns The account's state after the conversion, or the error that stopped it
   */
  async convertTrialToPaid(
    accountId: string,
    billingCycle?: "monthly" | "yearly",
    convertedByUserId?: string
  ): Promise<Result<AccountTrialResponse, UseCaseError>> {
    return this.trials.convertTrialToPaid(accountId, billingCycle, convertedByUserId);
  }

  /**
   * @method getTrialStats
   * @description Aggregates the trial counts and the conversion rate.
   * @returns The trial counts and the conversion rate
   */
  async getTrialStats(): Promise<{
    totalTrials: number;
    activeTrials: number;
    expiredTrials: number;
    convertedTrials: number;
    trialsStartedThisMonth: number;
    conversionRate: number;
    expiringIn24Hours: number;
  }> {
    return this.trials.getTrialStats();
  }

  // Statistics operations
  /**
   * @method getSubscriptionStats
   * @description Aggregates revenue, plan distribution, churn risk and growth of the subscriptions.
   * @returns The subscription statistics, or the error that stopped them
   */
  async getSubscriptionStats(): Promise<Result<SubscriptionStats, UseCaseError>> {
    return this.stats.getSubscriptionStats();
  }
}
