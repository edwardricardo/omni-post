/**
 * @file accountLifecycleRoutes.ts
 * @description Fastify routes that list the administrators, and that read a customer account's
 *              billing breakdown and adjust its grandfathering expiry.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { IdSchema } from "@packages/api-common";
import type { AccountLifecycleQueryService } from "./accountLifecycleQueryService.js";
import type { AccountFilters } from "./accountLifecycleTypes.js";
import { requireAdminAuth } from "./auth/adminAuthMiddleware.js";
import { requirePermission } from "../auth/rbacMiddleware.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { removeUndefinedProperties } from "../utils/typeUtils.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { CustomerAccountBillingService } from "./CustomerAccountBillingService.js";

// Zod schemas for validation
const AdminRoleSchema = z.string().min(1);

const AccountParamsSchema = z.object({
  params: z.object({
    accountId: IdSchema,
  }),
});

const UpdateGrandfatheringSchema = z.object({
  params: z.object({ accountId: IdSchema }),
  body: z.object({ effectiveAt: z.string().datetime() }),
});

const queryBoolean = z.preprocess(
  (v) => (v === "true" ? true : v === "false" ? false : v),
  z.boolean()
);

const AccountFiltersSchema = z.object({
  query: z.object({
    role: AdminRoleSchema.optional(),
    isActive: queryBoolean.optional(),
    emailVerified: queryBoolean.optional(),
    mfaEnabled: queryBoolean.optional(),
    lastLoginAfter: z.string().datetime().optional(),
    lastLoginBefore: z.string().datetime().optional(),
    createdAfter: z.string().datetime().optional(),
    createdBefore: z.string().datetime().optional(),
    search: z.string().optional(),
    page: z.coerce.number().min(1).default(1),
    limit: z.coerce.number().min(1).max(100).default(50),
  }),
});

// BaseRouteHandler implementation
class AccountLifecycleHandler extends BaseRouteHandler {
  protected routeName = "account-lifecycle";

  constructor(
    private readonly accountQueryService: AccountLifecycleQueryService,
    private readonly billingService: CustomerAccountBillingService
  ) {
    super();
  }

  async listAccounts(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<z.infer<typeof AccountFiltersSchema>>(ctx, {
      query: AccountFiltersSchema.shape.query,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const { page, limit, ...filters } = validated.value.query;

    // Convert date strings to Date objects
    const processedFilters = {
      ...filters,
      ...(filters.lastLoginAfter && { lastLoginAfter: new Date(filters.lastLoginAfter) }),
      ...(filters.lastLoginBefore && { lastLoginBefore: new Date(filters.lastLoginBefore) }),
      ...(filters.createdAfter && { createdAfter: new Date(filters.createdAfter) }),
      ...(filters.createdBefore && { createdBefore: new Date(filters.createdBefore) }),
    };

    const result = await this.accountQueryService.listAccounts(
      removeUndefinedProperties(processedFilters) as AccountFilters,
      page,
      limit
    );

    if (!result.ok) {
      return this.sendError(ctx, 500, "Internal server error");
    }

    const { accounts, total } = result.value;
    const totalPages = Math.ceil(total / limit);

    return this.sendSuccess(ctx, {
      accounts,
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    });
  }

  async getAccountBilling(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<z.infer<typeof AccountParamsSchema>>(ctx, {
      params: AccountParamsSchema.shape.params,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid parameters");
    }

    const { accountId } = validated.value.params;

    try {
      const result = await this.billingService.getAccountBilling(accountId);
      if (!result.ok) {
        if (result.error.code === "NOT_FOUND") {
          return this.sendError(ctx, 404, "Account not found");
        }
        return reply.code(500).send({
          ok: false,
          error: { code: result.error.code, message: result.error.message },
        });
      }
      return this.sendSuccess(ctx, result.value);
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : String(error);
      const stack = error instanceof Error ? error.stack : "";
      this.logError(ctx, "Failed to get account billing", { error: msg, stack });
      return this.sendError(ctx, 500, `Billing error: ${msg}`);
    }
  }
  /**
   * @method updateGrandfathering
   * @description Moves the grandfathering expiry of the account's subscription to a future date.
   * @param request - The request, whose path names the account and whose body names the date
   * @param reply - The reply the outcome is sent on
   */
  async updateGrandfathering(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validated = await this.validateRequest<z.infer<typeof UpdateGrandfatheringSchema>>(ctx, {
      params: UpdateGrandfatheringSchema.shape.params,
      body: UpdateGrandfatheringSchema.shape.body,
    });
    if (!validated.ok) return this.sendError(ctx, 400, "Invalid request data");

    const { accountId } = validated.value.params;
    const newDate = new Date(validated.value.body.effectiveAt);
    if (newDate <= new Date()) return this.sendError(ctx, 400, "Date must be in the future");

    try {
      const result = await this.billingService.updateGrandfathering(accountId, newDate);
      if (!result.ok) {
        return this.sendError(ctx, 404, "No grandfathered subscription found");
      }
      return this.sendSuccess(ctx, result.value);
    } catch (error: unknown) {
      this.logError(ctx, "Failed to update grandfathering", {
        error: error instanceof Error ? error.message : String(error),
      });
      return this.sendError(ctx, 500, "Internal server error");
    }
  }
}

// Fastify v5.6.1 Plugin Implementation
const accountLifecycleRoutes: FastifyPluginAsync = async (fastify) => {
  const accountQueryService = fastify.container!.resolve<AccountLifecycleQueryService>(
    TOKENS.AccountLifecycleQueryService
  );
  const billingService = fastify.container!.resolve<CustomerAccountBillingService>(
    TOKENS.CustomerAccountBillingService
  );
  const handler = new AccountLifecycleHandler(accountQueryService, billingService);

  // List accounts with filtering and pagination
  fastify.get(
    "/admin/accounts",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.ACCOUNT_READ)],
      schema: { tags: ["Admin"], summary: "List accounts with filters" },
    },
    async (request, reply) => handler.listAccounts(request, reply)
  );

  // Get account billing breakdown
  fastify.get(
    "/admin/accounts/:accountId/billing",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.BILLING_READ)],
      schema: { tags: ["Admin"], summary: "Get account billing breakdown" },
    },
    async (request, reply) => handler.getAccountBilling(request, reply)
  );

  // Update grandfathering expiry
  fastify.patch(
    "/admin/accounts/:accountId/grandfathering",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.BILLING_MANAGE)],
      schema: { tags: ["Admin"], summary: "Adjust grandfathering expiry date" },
    },
    async (request, reply) => handler.updateGrandfathering(request, reply)
  );
};

export { accountLifecycleRoutes };
