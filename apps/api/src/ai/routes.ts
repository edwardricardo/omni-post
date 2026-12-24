/**
 * @file routes.ts
 * @description REST API endpoints for AI-powered content generation with brand voice
 *              integration, and the audience prediction endpoint.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import type { AIService } from "./aiService.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { GetBrandVoiceQuery } from "@core/brand-voice/GetBrandVoiceQuery.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";

// ============================================================================
// Zod Validation Schemas
// ============================================================================

const MessageSchema = z.object({
  role: z.enum(["system", "user", "assistant"]),
  content: z.string(),
});

const GenerateOptionsSchema = z
  .object({
    model: z.string().optional(),
    maxTokens: z.number().optional(),
    temperature: z.number().optional(),
    topP: z.number().optional(),
  })
  .optional();

const GenerateContentBodySchema = z.object({
  messages: z.array(MessageSchema).min(1, { message: "Messages array cannot be empty" }),
  options: GenerateOptionsSchema,
  provider: z.string().optional(),
});

// ============================================================================
// Route Handler Implementation
// ============================================================================

class AiRouteHandler extends BaseRouteHandler {
  protected routeName = "ai";

  constructor(
    private readonly aiService: AIService,
    private readonly getBrandVoiceQuery?: GetBrandVoiceQuery
  ) {
    super();
  }

  /**
   * Resolves the active brand voice system prompt for the given account.
   * Returns undefined when no brand voice is configured.
   */
  private async resolveBrandVoicePrompt(accountId: string): Promise<string | undefined> {
    if (!this.getBrandVoiceQuery) {
      return undefined;
    }
    const result = await this.getBrandVoiceQuery.execute({ accountId });
    if (!result.ok || !result.value || !result.value.isActive) {
      return undefined;
    }
    return result.value.systemPrompt;
  }

  /**
   * @method generateContent
   * @description POST /generate. Generates content from the messages for the signed-in Member's
   *   account, whose active brand voice becomes the system message when the messages carry none.
   * @param request - The request, whose body carries the messages and the options
   * @param reply - The reply the content is sent on
   */
  async generateContent(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, GenerateContentBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Messages array is required");
      }

      const principal = request.customerUser;
      if (principal === undefined) {
        sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
        return;
      }

      const { accountId } = principal;
      const { messages, options } = validation.value;
      const brandVoicePrompt = await this.resolveBrandVoicePrompt(accountId);
      const effectiveMessages =
        brandVoicePrompt && !messages.some((m) => m.role === "system")
          ? [{ role: "system" as const, content: brandVoicePrompt }, ...messages]
          : messages;
      const result = await this.aiService.generateContent(
        effectiveMessages,
        options as import("./types.js").GenerationOptions | undefined,
        accountId
      );

      this.sendSuccess(ctx, result, 200);
    } catch (error: unknown) {
      this.handleUnexpectedError(ctx, error);
    }
  }
}

// ============================================================================
// Schema Exports (for tests and external consumers)
// ============================================================================

export { MessageSchema, GenerateOptionsSchema, GenerateContentBodySchema };

// ============================================================================
// Fastify Plugin Export
// ============================================================================

const aiRoutes: FastifyPluginAsync = async (fastify) => {
  const aiService = fastify.container!.resolve<AIService>(TOKENS.AIService);
  const getBrandVoiceQuery = fastify.container!.resolve<GetBrandVoiceQuery>(
    TOKENS.GetBrandVoiceQuery
  );
  const handler = new AiRouteHandler(aiService, getBrandVoiceQuery);

  fastify.post(
    "/generate",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["AI"], summary: "Generate content with AI" },
    },
    async (request, reply) => handler.generateContent(request, reply)
  );

  // ─── Predictive analytics ─────────────────────────────────────────────────
  // The endpoint below responds with 501 NOT_IMPLEMENTED, so the frontend
  // (`usePredictiveData`) surfaces a clear "feature in development" state
  // instead of silently receiving a 404.

  fastify.post(
    "/predict-audience",
    {
      preHandler: [requireClientAuth],
      schema: {
        tags: ["AI"],
        summary:
          "Predict audience engagement, segments, and optimisation suggestions (scaffolded — pending impl)",
      },
    },
    async (_request, reply) =>
      reply.status(501).send({
        ok: false,
        error: "NOT_IMPLEMENTED",
        message:
          "Predictive audience analysis endpoint is scaffolded but the backend implementation is pending.",
      })
  );
};

export default aiRoutes;
