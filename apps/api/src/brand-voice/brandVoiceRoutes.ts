/**
 * @file brandVoiceRoutes.ts
 * @description REST API routes for Brand Voice Profiles.
 *
 *   GET    /api/ai/brand-voice              → GetBrandVoiceQuery
 *   POST   /api/ai/brand-voice              → UpsertBrandVoiceUseCase (create or update)
 *   DELETE /api/ai/brand-voice/:accountId   → DeleteBrandVoiceUseCase
 *
 *   The voice belongs to the signed-in Member's Organization; the path's account must be that one.
 *
 * @layer infrastructure
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { TOKENS } from "../infrastructure/container/types.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";
import { requireCallerOwnsAccountParam } from "../auth/requireCallerOwnsAccountParam.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import type { GetBrandVoiceQuery } from "@core/brand-voice/GetBrandVoiceQuery.js";
import type { UpsertBrandVoiceUseCase } from "@core/brand-voice/UpsertBrandVoiceUseCase.js";
import type { DeleteBrandVoiceUseCase } from "@core/brand-voice/DeleteBrandVoiceUseCase.js";

// ============================================================================
// Schemas
// ============================================================================

const UpsertBodySchema = z.object({
  name: z.string().min(1).max(100),
  systemPrompt: z.string().min(1).max(2000),
  tone: z.array(z.string()).optional(),
  examples: z.array(z.string()).optional(),
  isActive: z.boolean().optional(),
});

// ============================================================================
// Handler
// ============================================================================

class BrandVoiceRouteHandler extends BaseRouteHandler {
  protected routeName = "brand-voice";

  constructor(
    private readonly getQuery: GetBrandVoiceQuery,
    private readonly upsertUseCase: UpsertBrandVoiceUseCase,
    private readonly deleteUseCase: DeleteBrandVoiceUseCase
  ) {
    super();
  }

  /** The signed-in Member's Organization, or null once the 401 of a request with none is sent. */
  private organizationId({ request, reply }: RouteContext): string | null {
    const principal = request.customerUser;
    if (principal === undefined) {
      sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
      return null;
    }
    return principal.accountId;
  }

  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const accountId = this.organizationId(ctx);
    if (accountId === null) return;

    const result = await this.getQuery.execute({ accountId });
    if (!result.ok) {
      return this.sendError(ctx, 400, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  async upsert(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const bodyValidation = await this.validateBody(ctx, UpsertBodySchema);
    if (!bodyValidation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const accountId = this.organizationId(ctx);
    if (accountId === null) return;

    const { name, systemPrompt, tone, examples, isActive } = bodyValidation.value;
    const result = await this.upsertUseCase.execute({
      accountId,
      name,
      systemPrompt,
      ...(tone !== undefined && { tone }),
      ...(examples !== undefined && { examples }),
      ...(isActive !== undefined && { isActive }),
    });
    if (!result.ok) {
      return this.sendError(ctx, 400, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  async delete(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const accountId = this.organizationId(ctx);
    if (accountId === null) return;

    const result = await this.deleteUseCase.execute({ accountId });
    if (!result.ok) {
      return this.sendError(ctx, 400, result.error.message);
    }

    this.sendSuccess(ctx, { deleted: true });
  }
}

// ============================================================================
// Plugin
// ============================================================================

/**
 * @description Fastify plugin registering the brand voice routes, each behind client authentication: `GET
 *   /ai/brand-voice` reads the profile of the signed-in Member's Organization, `POST /ai/brand-voice` creates or
 *   updates it, and `DELETE /ai/brand-voice/:accountId` deletes it, answering 404 when the path names another
 *   Organization. Each route answers 400 for an invalid request or a use case error.
 * @param app - Fastify instance whose container supplies the query and the use cases
 */
export const brandVoiceRoutes: FastifyPluginAsync = async (app) => {
  const handler = new BrandVoiceRouteHandler(
    app.container.resolve<GetBrandVoiceQuery>(TOKENS.GetBrandVoiceQuery),
    app.container.resolve<UpsertBrandVoiceUseCase>(TOKENS.UpsertBrandVoiceUseCase),
    app.container.resolve<DeleteBrandVoiceUseCase>(TOKENS.DeleteBrandVoiceUseCase)
  );

  app.get(
    "/ai/brand-voice",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Brand Voice"], summary: "Get brand voice profiles" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.get(request, reply)
  );

  app.post(
    "/ai/brand-voice",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Brand Voice"], summary: "Create brand voice profile" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.upsert(request, reply)
  );

  app.delete(
    "/ai/brand-voice/:accountId",
    {
      preHandler: [requireClientAuth, requireCallerOwnsAccountParam("brand-voice")],
      schema: { tags: ["Brand Voice"], summary: "Delete brand voice profile" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.delete(request, reply)
  );
};
