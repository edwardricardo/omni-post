/**
 * @file routes.ts
 * @description REST API endpoints for AI-powered content generation, analysis,
 *              optimization, image generation, and brand voice integration.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import type { AIService } from "./aiService.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { GetBrandVoiceQuery } from "@core/brand-voice/GetBrandVoiceQuery.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";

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
  accountId: z.string().uuid().optional(),
});

const AnalysisTypeSchema = z.enum(["sentiment", "tone", "readability", "engagement"]);

const AnalyzeContentBodySchema = z.object({
  content: z.string().min(1),
  analysisType: AnalysisTypeSchema,
  provider: z.string().optional(),
  accountId: z.string().uuid().optional(),
});

const OptimizeContentBodySchema = z.object({
  content: z.string().min(1),
  platform: z.string().min(1),
  brandVoice: z.string().optional(),
  provider: z.string().optional(),
  accountId: z.string().uuid().optional(),
});

const PredictPerformanceBodySchema = z.object({
  content: z.string().min(1),
  platform: z.string().min(1),
  historicalData: z.array(z.any()).optional(),
  provider: z.string().optional(),
  accountId: z.string().uuid().optional(),
});

const VariationTypeSchema = z.enum(["tone", "length", "audience"]);

const GenerateVariationsBodySchema = z.object({
  content: z.string().min(1),
  variationType: VariationTypeSchema,
  count: z.number().int().min(1).max(10),
  provider: z.string().optional(),
  accountId: z.string().uuid().optional(),
});

const SmartAnalysisBodySchema = z.object({
  content: z.string().min(1),
  platform: z.string().optional().default("twitter"),
  brandVoice: z.string().optional(),
  includeOptimization: z.boolean().optional().default(true),
  includePrediction: z.boolean().optional().default(true),
  includeVariations: z.boolean().optional().default(false),
  variationCount: z.number().int().min(1).max(10).optional().default(3),
  accountId: z.string().uuid().optional(),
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
   * Returns undefined when no brand voice is configured or accountId is absent.
   */
  private async resolveBrandVoicePrompt(accountId?: string): Promise<string | undefined> {
    if (!accountId || !this.getBrandVoiceQuery) {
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
   * @description POST /generate. Generates content from the messages; the account's active
   *   brand voice becomes the system message when the messages carry none.
   * @param request - The request, whose body carries the messages, the options and the account
   * @param reply - The reply the content is sent on
   */
  async generateContent(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, GenerateContentBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Messages array is required");
      }

      const { messages, options, accountId } = validation.value;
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

  /**
   * @method analyzeContent
   * @description POST /analyze. Analyzes content for sentiment, tone, readability or engagement.
   * @param request - The request, whose body carries the content, the analysis type and the
   *   account
   * @param reply - The reply the analysis is sent on
   */
  async analyzeContent(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, AnalyzeContentBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Content and analysisType are required");
      }

      const { content, analysisType, accountId } = validation.value;
      const result = await this.aiService.analyzeContent(content, analysisType, accountId);

      this.sendSuccess(ctx, result, 200);
    } catch (error: unknown) {
      this.handleUnexpectedError(ctx, error);
    }
  }

  /**
   * @method optimizeContent
   * @description POST /optimize. Optimizes content for a platform, in the body's brand voice or
   *   else the account's active one.
   * @param request - The request, whose body carries the content, the platform, the brand voice
   *   and the account
   * @param reply - The reply the optimization is sent on
   */
  async optimizeContent(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, OptimizeContentBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Content and platform are required");
      }

      const { content, platform, brandVoice, accountId } = validation.value;
      const effectiveBrandVoice = brandVoice ?? (await this.resolveBrandVoicePrompt(accountId));
      const result = await this.aiService.optimizeContent(
        content,
        platform,
        effectiveBrandVoice,
        accountId
      );

      this.sendSuccess(ctx, result, 200);
    } catch (error: unknown) {
      this.handleUnexpectedError(ctx, error);
    }
  }

  /**
   * @method predictPerformance
   * @description POST /predict. Estimates content performance using AI provider analysis.
   *   Delegates to an external AI provider (OpenAI, Gemini, Perplexity) for
   *   content-based performance estimation; results are AI-assisted estimates, not
   *   statistically validated predictions.
   * @param request - The request, whose body carries the content, the platform, the optional
   *   historical data and the account
   * @param reply - The reply the estimate is sent on
   */
  async predictPerformance(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, PredictPerformanceBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Content and platform are required");
      }

      const { content, platform, historicalData, accountId } = validation.value;
      const result = await this.aiService.predictPerformance(
        content,
        platform,
        historicalData,
        accountId
      );

      this.sendSuccess(ctx, result, 200);
    } catch (error: unknown) {
      this.handleUnexpectedError(ctx, error);
    }
  }

  /**
   * @method generateVariations
   * @description POST /variations. Generates up to 10 variations of the content.
   * @param request - The request, whose body carries the content, the variation type, the count
   *   and the account
   * @param reply - The reply the variations are sent on
   */
  async generateVariations(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, GenerateVariationsBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Content, variationType, and count are required");
      }

      const { content, variationType, count, accountId } = validation.value;
      const result = await this.aiService.generateVariations(
        content,
        variationType,
        count,
        accountId
      );

      this.sendSuccess(ctx, result, 200);
    } catch (error: unknown) {
      this.handleUnexpectedError(ctx, error);
    }
  }

  /**
   * @method smartAnalysis
   * @description POST /smart-analysis. Combined content analysis (runs multiple analyses in
   *   parallel). Orchestrates sentiment, tone, readability, and engagement analyses
   *   via external AI providers. Despite the "smart" naming, this is a
   *   parallel aggregation of AI provider responses, not a proprietary
   *   ML pipeline.
   * @param request - The request, whose body carries the content, the platform, the brand voice,
   *   which extra analyses to include and the account
   * @param reply - The reply the combined analysis is sent on
   */
  async smartAnalysis(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const validation = await this.validateBody(ctx, SmartAnalysisBodySchema);
      if (!validation.ok) {
        return this.sendError(ctx, 400, "Content is required");
      }

      const { accountId, ...analysisParams } = validation.value;
      const brandVoicePrompt = await this.resolveBrandVoicePrompt(accountId);
      const effectiveParams = brandVoicePrompt
        ? { ...analysisParams, brandVoice: analysisParams.brandVoice ?? brandVoicePrompt }
        : analysisParams;
      const results = await this.aiService.smartAnalysis(effectiveParams);

      this.sendSuccess(
        ctx,
        {
          success: true,
          ...results,
        },
        200
      );
    } catch (error: unknown) {
      this.handleUnexpectedError(ctx, error);
    }
  }
}

// ============================================================================
// Schema Exports (for tests and external consumers)
// ============================================================================

export {
  MessageSchema,
  GenerateOptionsSchema,
  GenerateContentBodySchema,
  AnalysisTypeSchema,
  AnalyzeContentBodySchema,
  OptimizeContentBodySchema,
  PredictPerformanceBodySchema,
  VariationTypeSchema,
  GenerateVariationsBodySchema,
  SmartAnalysisBodySchema,
};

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

  fastify.post(
    "/analyze",
    { preHandler: [requireClientAuth], schema: { tags: ["AI"], summary: "Analyze content" } },
    async (request, reply) => handler.analyzeContent(request, reply)
  );

  fastify.post(
    "/optimize",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["AI"], summary: "Optimize content for platform" },
    },
    async (request, reply) => handler.optimizeContent(request, reply)
  );

  fastify.post(
    "/predict",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["AI"], summary: "Estimate content performance" },
    },
    async (request, reply) => handler.predictPerformance(request, reply)
  );

  fastify.post(
    "/variations",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["AI"], summary: "Generate content variations" },
    },
    async (request, reply) => handler.generateVariations(request, reply)
  );

  fastify.post(
    "/smart-analysis",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["AI"], summary: "Combined content analysis" },
    },
    async (request, reply) => handler.smartAnalysis(request, reply)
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
