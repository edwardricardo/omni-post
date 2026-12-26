/**
 * @file SubscriptionAccountHandler.ts
 * @description Route handler for account subscription management: filtered listing and limit
 *              validation.
 * @layer infrastructure
 */

import { FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../../lib/route-handler/index.js";
import type { SubscriptionService } from "@core/billing/index.js";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";
import { removeUndefinedProperties } from "../../utils/typeUtils.js";
import {
  ParamsWithAccountIdSchema,
  SubscriptionFiltersSchema,
  ValidateLimitsSchema,
} from "../subscriptionSchemas.js";

export class SubscriptionAccountHandler extends BaseRouteHandler {
  protected routeName = "subscription-account";

  constructor(private readonly subscriptionService: SubscriptionService) {
    super();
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
}
