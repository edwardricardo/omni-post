/**
 * @file SubscriptionAccountHandler.ts
 * @description Route handler for account subscription management including plan changes,
 *              filtering, limit validation, suspension, and bulk upgrades.
 * @layer infrastructure
 */

import { FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../../lib/route-handler/index.js";
import type { SubscriptionService } from "@core/billing/index.js";
import type { ChangeAccountSubscriptionUseCase } from "@core/billing/ChangeAccountSubscriptionUseCase.js";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";
import { removeUndefinedProperties } from "../../utils/typeUtils.js";
import {
  ParamsWithAccountIdSchema,
  ChangeSubscriptionSchema,
  SubscriptionFiltersSchema,
  ValidateLimitsSchema,
  SuspendSubscriptionSchema,
  BulkUpgradeSchema,
} from "../subscriptionSchemas.js";

export class SubscriptionAccountHandler extends BaseRouteHandler {
  protected routeName = "subscription-account";

  constructor(
    private readonly subscriptionService: SubscriptionService,
    private readonly changeSubscriptionUseCase: ChangeAccountSubscriptionUseCase
  ) {
    super();
  }

  /**
   * @method updateAccountSubscription
   * @description Runs the change-subscription use case for the account in the path with the bundle id, providers and
   *              cancel-at-period-end flag of the body that are present. Answers 400 for invalid parameters, 404 when
   *              the use case reports NOT_FOUND and 400 with its message for any other use case error.
   * @param request - Fastify request
   * @param reply - Fastify reply the response is written to
   */
  async updateAccountSubscription(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<{
      params: z.infer<typeof ParamsWithAccountIdSchema>;
      body: z.infer<typeof ChangeSubscriptionSchema>;
    }>(ctx, {
      params: ParamsWithAccountIdSchema,
      body: ChangeSubscriptionSchema,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid request parameters");
    }

    const { accountId } = validated.value.params;
    const changeRequest = validated.value.body;

    const result = await this.changeSubscriptionUseCase.execute({
      accountId,
      ...(changeRequest.bundleId !== undefined && { bundleId: changeRequest.bundleId }),
      ...(changeRequest.providers !== undefined && { providers: changeRequest.providers }),
      ...(changeRequest.cancelAtPeriodEnd !== undefined && {
        cancelAtPeriodEnd: changeRequest.cancelAtPeriodEnd,
      }),
    });

    if (!result.ok) {
      const error = result.error;
      if (error.code === "NOT_FOUND") {
        return this.sendError(ctx, 404, error.message);
      }
      return this.sendError(ctx, 400, error.message);
    }

    this.logInfo(ctx, "Updated account subscription", { accountId });
    return this.sendSuccess(ctx, {
      subscription: result.value,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * @method listSubscriptions
   * @description Lists provider subscriptions through the subscription service with the query filters, one page at a
   *              time, and answers the page with its pagination (total, total pages, next and previous flags). Answers
   *              400 for an invalid query.
   * @param request - Fastify request
   * @param reply - Fastify reply the response is written to
   */
  async listSubscriptions(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<{
      query: z.infer<typeof SubscriptionFiltersSchema>;
    }>(ctx, {
      query: SubscriptionFiltersSchema,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const query = validated.value.query;
    const { page, limit, ...filters } = query;

    const { subscriptions, total } = await this.subscriptionService.listProviderSubscriptions(
      removeUndefinedProperties(filters) as Parameters<
        SubscriptionService["listProviderSubscriptions"]
      >[0],
      page,
      limit
    );
    const totalPages = Math.ceil(total / limit);

    this.logInfo(ctx, "Listed subscriptions", { count: subscriptions.length, total });
    return this.sendSuccess(ctx, {
      subscriptions,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * @method validateLimits
   * @description Checks the subscription limits of the account in the path for an operation and amount of the body
   *              through the subscription service. Answers 400 for invalid parameters, 404 when the account is not found
   *              and 500 with a generic message for any other service error.
   * @param request - Fastify request
   * @param reply - Fastify reply the response is written to
   */
  async validateLimits(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<{
      params: z.infer<typeof ParamsWithAccountIdSchema>;
      body: z.infer<typeof ValidateLimitsSchema>;
    }>(ctx, {
      params: ParamsWithAccountIdSchema,
      body: ValidateLimitsSchema,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid request parameters");
    }

    const { accountId } = validated.value.params;
    const { operation, amount } = validated.value.body;

    const result = await this.subscriptionService.validateSubscriptionLimits(
      accountId,
      operation,
      amount
    );

    if (!result.ok) {
      if (result.error.code === USE_CASE_ERRORS.NOT_FOUND) {
        return this.sendError(ctx, 404, "Account not found");
      }
      return this.sendError(ctx, 500, "Internal server error");
    }

    this.logInfo(ctx, "Validated subscription limits", { accountId, operation, amount });
    return this.sendSuccess(ctx, {
      validation: result.value,
      operation,
      amount,
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * @method suspendSubscription
   * @description Suspends the subscription of the account in the path through the subscription service, with the reason
   *              of the body and the id of the authenticated user when there is one. Answers 400 for invalid
   *              parameters, 404 when the account is not found and 500 with a generic message for any other service error.
   * @param request - Fastify request
   * @param reply - Fastify reply the response is written to
   */
  async suspendSubscription(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<{
      params: z.infer<typeof ParamsWithAccountIdSchema>;
      body: z.infer<typeof SuspendSubscriptionSchema>;
    }>(ctx, {
      params: ParamsWithAccountIdSchema,
      body: SuspendSubscriptionSchema,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid request parameters");
    }

    const { accountId } = validated.value.params;
    const { reason } = validated.value.body;
    const suspendedByUserId = request.auth?.user?.id;

    const result = await this.subscriptionService.suspendSubscription(
      accountId,
      reason,
      suspendedByUserId
    );

    if (!result.ok) {
      if (result.error.code === USE_CASE_ERRORS.NOT_FOUND) {
        return this.sendError(ctx, 404, "Account not found");
      }
      return this.sendError(ctx, 500, "Internal server error");
    }

    this.logInfo(ctx, "Suspended subscription", { accountId, reason });
    return this.sendSuccess(ctx, {
      message: "Subscription suspended successfully",
      timestamp: new Date().toISOString(),
    });
  }

  /**
   * @method bulkUpgrade
   * @description Runs the change-subscription use case once per account id of the body, with the account id as its only
   *              input, and answers how many runs succeeded and failed. The new tier of the body is echoed in the
   *              response and the log; the new tier, the billing cycle and the reason are not passed to the use case.
   *              Answers 400 for invalid parameters.
   * @param request - Fastify request
   * @param reply - Fastify reply the response is written to
   */
  async bulkUpgrade(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<{
      body: z.infer<typeof BulkUpgradeSchema>;
    }>(ctx, {
      body: BulkUpgradeSchema,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid request parameters");
    }

    const {
      accountIds,
      newTier,
      billingCycle: _billingCycle,
      reason: _reason,
    } = validated.value.body;
    const _upgradedByUserId = request.auth?.user?.id;

    const results = await Promise.allSettled(
      accountIds.map((accountId) =>
        this.changeSubscriptionUseCase.execute({
          accountId,
        })
      )
    );

    const successful = results.filter((r) => r.status === "fulfilled" && r.value.ok).length;
    const failed = results.length - successful;

    this.logInfo(ctx, "Bulk upgrade completed", {
      total: accountIds.length,
      successful,
      failed,
      newTier,
    });

    return this.sendSuccess(ctx, {
      total: accountIds.length,
      successful,
      failed,
      newTier,
      timestamp: new Date().toISOString(),
    });
  }
}
