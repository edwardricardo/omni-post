/**
 * @file aiService.ts
 * @description High-level AI service providing content generation, analysis,
 *   optimization, and smart analysis. Delegates to AiRequestService for
 *   BYOK/pool routing and rate limiting.
 * @layer infrastructure
 */
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";
import type { CachePort } from "@ports/core";
import { BaseService } from "../services/BaseService.js";
import { AppError } from "../lib/errors/AppError.js";
import { type Result, ok, err } from "@shared/types";
import { logger } from "../lib/logger.js";
import { AIOrchestrator } from "./orchestrator.js";
import type { AICircuitBreaker } from "./providers/AICircuitBreaker.js";
import type { RateLimiterPort } from "@ports/core";
import type {
  ImageGenerationOptions,
  ImageGenerationResult,
  AIResponse,
  AITask,
  StructuredOutputSpec,
} from "./types.js";
import type { AIMessage, GenerationOptions as AIGenerateOptions } from "./types.js";
import type { AiRequestService } from "@core/ai/AiRequestService.js";

const aiServiceLogger = logger.child({ module: "ai", service: "AIService" });

type Message = AIMessage;
type GenerateOptions = AIGenerateOptions;

type AnalysisType = "sentiment" | "tone" | "readability" | "engagement";
type VariationType = "tone" | "length" | "audience";

interface SmartAnalysisParams {
  content: string;
  platform?: string | undefined;
  brandVoice?: string | undefined;
  includeOptimization?: boolean | undefined;
  includePrediction?: boolean | undefined;
  includeVariations?: boolean | undefined;
  variationCount?: number | undefined;
  accountId?: string | undefined;
}

interface SmartAnalysisResult {
  content: string;
  platform: string;
  analysis: {
    sentiment?: unknown;
    tone?: unknown;
    readability?: unknown;
    engagement?: unknown;
  };
  optimization?: unknown;
  prediction?: unknown;
  variations?: unknown;
  metadata: {
    providersUsed: string[];
    totalLatency: number;
    timestamp: string;
  };
}

/**
 * @class AIService
 * @description Orchestrates content analysis via external AI providers.
 *   Uses AiRequestService for BYOK/pool routing and rate limiting.
 *   Falls back to an env-based orchestrator for requests without an account and for
 *   structured generation, embeddings and images, which have no BYOK routing.
 */
export class AIService extends BaseService {
  private adminOrchestrator: AIOrchestrator | null = null;

  constructor(
    private readonly aiRequestService: AiRequestService,
    private readonly scheduler: BackgroundTaskScheduler,
    private readonly cache: CachePort,
    private readonly circuitBreaker?: AICircuitBreaker,
    private readonly rateLimiter?: RateLimiterPort
  ) {
    super("AIService");
  }

  /**
   * @method getAdminOrchestrator
   * @description Lazily creates the env-based orchestrator of the requests that don't go
   *   through BYOK routing.
   */
  private getAdminOrchestrator(): AIOrchestrator {
    if (!this.adminOrchestrator) {
      this.adminOrchestrator = AIOrchestrator.createFromEnv(
        this.scheduler,
        this.cache,
        this.circuitBreaker,
        this.rateLimiter
      );
    }
    return this.adminOrchestrator;
  }

  /**
   * @method generateContent
   * @description Generates content via BYOK or pool provider.
   * @param messages - Conversation messages
   * @param options - Generation options
   * @param accountId - Account for BYOK/rate-limit resolution
   * @returns The generated content with its provider metadata; throws an external-service
   *   `AppError` when generation fails
   */
  async generateContent(messages: Message[], options?: GenerateOptions, accountId?: string) {
    return this.execute(
      { operation: "generateContent", metadata: { messageCount: messages.length } },
      async () => {
        if (accountId) {
          const task: AITask = {
            type: "generate",
            data: { messages, ...(options !== undefined && { options }) },
          };
          const result = await this.aiRequestService.executeRequest({ accountId, task });
          if (!result.ok) {
            throw AppError.externalService("AI", `Content generation failed: ${result.error}`);
          }
          return {
            success: true,
            content: result.value.response,
            metadata: {
              provider: result.value.provider,
              model: result.value.model,
              tokensUsed: result.value.tokensUsed,
              isByok: result.value.isByok,
            },
          };
        }

        // Fallback for requests without accountId.
        const orchestrator = this.getAdminOrchestrator();
        const result = await orchestrator.generateContent(messages, options);
        if (!result.ok) {
          const errorMsg =
            typeof result.error === "string"
              ? result.error
              : result.error?.message || "Content generation failed";
          throw AppError.externalService("AI", errorMsg);
        }
        return { success: true, content: result.value, metadata: result.metadata };
      }
    );
  }

  /**
   * @method generateStructured
   * @description Schema-validated structured generation via the pool
   *   orchestrator's native structured-output path. Returns a `Result` and
   *   never throws across the port boundary. Routes through the pool/admin
   *   orchestrator; per-account (BYOK) structured routing is not yet wired.
   * @param messages - Conversation messages.
   * @param spec - Technology-free structured-output spec (name/schema/parse).
   * @param options - Generation options.
   * @param _accountId - Per-account routing key; unused until BYOK structured
   *   routing is wired.
   * @returns Result of the validated value `T`, or `"AI_ERROR"`.
   */
  async generateStructured<T>(
    messages: Message[],
    spec: StructuredOutputSpec<T>,
    options?: GenerateOptions,
    _accountId?: string
  ): Promise<Result<T, "AI_ERROR">> {
    try {
      const orchestrator = this.getAdminOrchestrator();
      const res = await orchestrator.generateStructured<T>(messages, spec, options);
      if (!res.ok || res.value === undefined) {
        aiServiceLogger.warn(
          { schema: spec.name, error: res.error?.code ?? "UNKNOWN" },
          "Structured generation failed across all providers"
        );
        return err("AI_ERROR");
      }
      return ok(res.value);
    } catch (error: unknown) {
      aiServiceLogger.error({ err: error, schema: spec.name }, "Structured generation threw");
      return err("AI_ERROR");
    }
  }

  /**
   * @method generateEmbeddings
   * @description Generates dense vector embeddings via the orchestrator's
   *   cross-provider routing. Providers without `supportsEmbeddings` are
   *   skipped automatically.
   * @param texts - One or more strings to embed.
   * @param options - Override the model or dimensions (default 768).
   * @param _accountId - Per-account routing key; unused until BYOK
   *   embeddings routing is wired.
   * @returns Result of the embedding matrix, or `"AI_ERROR"`.
   */
  async generateEmbeddings(
    texts: string[],
    options?: { model?: string; dimensions?: number },
    _accountId?: string
  ): Promise<Result<number[][], "AI_ERROR">> {
    try {
      const orchestrator = this.getAdminOrchestrator();
      const res = await orchestrator.generateEmbeddings(texts, options);
      if (!res.ok || res.value === undefined) {
        aiServiceLogger.warn(
          { textCount: texts.length, error: res.error?.code ?? "UNKNOWN" },
          "Embeddings generation failed across all providers"
        );
        return err("AI_ERROR");
      }
      return ok(res.value);
    } catch (error: unknown) {
      aiServiceLogger.error({ err: error, textCount: texts.length }, "Embeddings generation threw");
      return err("AI_ERROR");
    }
  }

  /**
   * @method analyzeContent
   * @description Analyzes content via BYOK or pool provider.
   * @param content - The text to analyze
   * @param analysisType - Sentiment, tone, readability or engagement
   * @param accountId - Account for BYOK/rate-limit resolution; without one the pool answers
   * @returns The analysis with its provider metadata; throws an external-service `AppError`
   *   when the analysis fails
   */
  async analyzeContent(content: string, analysisType: AnalysisType, accountId?: string) {
    return this.execute({ operation: "analyzeContent", metadata: { analysisType } }, async () => {
      if (accountId) {
        const task: AITask = { type: "analyze", data: { content, analysisType } };
        const result = await this.aiRequestService.executeRequest({ accountId, task });
        if (!result.ok) {
          throw AppError.externalService("AI", `Content analysis failed: ${result.error}`);
        }
        return {
          success: true,
          analysis: result.value.response,
          metadata: {
            provider: result.value.provider,
            model: result.value.model,
            tokensUsed: result.value.tokensUsed,
            isByok: result.value.isByok,
          },
        };
      }

      const orchestrator = this.getAdminOrchestrator();
      const result = await orchestrator.analyzeContent(content, analysisType);
      if (!result.ok) {
        const errorMsg =
          typeof result.error === "string"
            ? result.error
            : result.error?.message || "Content analysis failed";
        throw AppError.externalService("AI", errorMsg);
      }
      return { success: true, analysis: result.value, metadata: result.metadata };
    });
  }

  /**
   * @method optimizeContent
   * @description Optimizes content for a platform via BYOK or pool provider.
   * @param content - The text to optimize
   * @param platform - The platform it is optimized for
   * @param brandVoice - The brand voice the optimization keeps, when one is set
   * @param accountId - Account for BYOK/rate-limit resolution; without one the pool answers
   * @returns The optimization with its provider metadata; throws an external-service `AppError`
   *   when the optimization fails
   */
  async optimizeContent(
    content: string,
    platform: string,
    brandVoice?: string,
    accountId?: string
  ) {
    return this.execute({ operation: "optimizeContent", metadata: { platform } }, async () => {
      if (accountId) {
        const task: AITask = {
          type: "optimize",
          data: { content, platform, ...(brandVoice && { brandVoice }) },
        };
        const result = await this.aiRequestService.executeRequest({ accountId, task });
        if (!result.ok) {
          throw AppError.externalService("AI", `Content optimization failed: ${result.error}`);
        }
        return {
          success: true,
          optimization: result.value.response,
          metadata: {
            provider: result.value.provider,
            model: result.value.model,
            tokensUsed: result.value.tokensUsed,
            isByok: result.value.isByok,
          },
        };
      }

      const orchestrator = this.getAdminOrchestrator();
      const result = await orchestrator.optimizeContent(content, platform, brandVoice);
      if (!result.ok) {
        const errorMsg =
          typeof result.error === "string"
            ? result.error
            : result.error?.message || "Content optimization failed";
        throw AppError.externalService("AI", errorMsg);
      }
      return { success: true, optimization: result.value, metadata: result.metadata };
    });
  }

  /**
   * @method predictPerformance
   * @description Predicts content performance via BYOK or pool provider.
   * @param content - The text whose performance is estimated
   * @param platform - The platform it would be published on
   * @param historicalData - Past performance rows the estimate may draw on
   * @param accountId - Account for BYOK/rate-limit resolution; without one the pool answers
   * @returns The estimate with its provider metadata; throws an external-service `AppError`
   *   when the estimate fails
   */
  async predictPerformance(
    content: string,
    platform: string,
    historicalData?: unknown[],
    accountId?: string
  ) {
    return this.execute({ operation: "predictPerformance", metadata: { platform } }, async () => {
      if (accountId) {
        const task: AITask = {
          type: "predict",
          data: { content, platform, ...(historicalData && { historicalData }) },
        };
        const result = await this.aiRequestService.executeRequest({ accountId, task });
        if (!result.ok) {
          throw AppError.externalService("AI", `Performance prediction failed: ${result.error}`);
        }
        return {
          success: true,
          prediction: result.value.response,
          metadata: {
            provider: result.value.provider,
            model: result.value.model,
            tokensUsed: result.value.tokensUsed,
            isByok: result.value.isByok,
          },
        };
      }

      const orchestrator = this.getAdminOrchestrator();
      const result = await orchestrator.predictPerformance(
        content,
        platform,
        historicalData as Record<string, unknown>[] | undefined
      );
      if (!result.ok) {
        const errorMsg =
          typeof result.error === "string"
            ? result.error
            : result.error?.message || "Performance prediction failed";
        throw AppError.externalService("AI", errorMsg);
      }
      return { success: true, prediction: result.value, metadata: result.metadata };
    });
  }

  /**
   * @method generateVariations
   * @description Generates content variations via BYOK or pool provider.
   * @param content - The text the variations start from
   * @param variationType - Whether the variations change the tone, the length or the audience
   * @param count - How many variations to ask for
   * @param accountId - Account for BYOK/rate-limit resolution; without one the pool answers
   * @returns The variations that came back as text, with their provider metadata; throws an
   *   external-service `AppError` when generation fails
   */
  async generateVariations(
    content: string,
    variationType: VariationType,
    count: number,
    accountId?: string
  ) {
    return this.execute(
      { operation: "generateVariations", metadata: { variationType, count } },
      async () => {
        if (accountId) {
          const task: AITask = { type: "variations", data: { content, variationType, count } };
          const result = await this.aiRequestService.executeRequest({ accountId, task });
          if (!result.ok) {
            throw AppError.externalService("AI", `Variation generation failed: ${result.error}`);
          }
          const variations = Array.isArray(result.value.response)
            ? result.value.response.filter((v): v is string => typeof v === "string")
            : [];
          return {
            success: true,
            variations,
            metadata: {
              provider: result.value.provider,
              model: result.value.model,
              tokensUsed: result.value.tokensUsed,
              isByok: result.value.isByok,
            },
          };
        }

        const orchestrator = this.getAdminOrchestrator();
        const result = await orchestrator.generateVariations(content, variationType, count);
        if (!result.ok) {
          const errorMsg =
            typeof result.error === "string"
              ? result.error
              : result.error?.message || "Variation generation failed";
          throw AppError.externalService("AI", errorMsg);
        }
        const variations = Array.isArray(result.value)
          ? result.value.filter((v): v is string => typeof v === "string")
          : [];
        return { success: true, variations, metadata: result.metadata };
      }
    );
  }

  /**
   * @method generateImage
   * @description Generates an image via the admin orchestrator using OpenAI image generation.
   *   Image generation always uses pool credentials (no BYOK for images).
   * @param options - The prompt, and the size, quality, style and number of images
   * @returns The orchestrator's response, the image or an error
   */
  async generateImage(options: ImageGenerationOptions): Promise<AIResponse<ImageGenerationResult>> {
    return this.execute(
      { operation: "generateImage", metadata: { prompt: options.prompt } },
      async () => {
        const orchestrator = this.getAdminOrchestrator();
        return orchestrator.generateImage(options);
      }
    );
  }

  /**
   * @method smartAnalysis
   * @description Runs multiple analyses in parallel for comprehensive content insights.
   * @param params - The content, the platform, the brand voice, which of the optimization,
   *   prediction and variations to include, and the account for BYOK routing
   * @returns The content and platform with each analysis that succeeded and the providers used;
   *   an analysis that fails is left out
   */
  async smartAnalysis(params: SmartAnalysisParams): Promise<SmartAnalysisResult> {
    return this.execute(
      {
        operation: "smartAnalysis",
        metadata: { platform: params.platform, includeOptimization: params.includeOptimization },
      },
      async () => {
        const {
          content,
          platform = "twitter",
          brandVoice,
          includeOptimization = true,
          includePrediction = true,
          includeVariations = false,
          variationCount = 3,
          accountId,
        } = params;

        // For smart analysis, if accountId is available use AiRequestService per sub-task
        // Otherwise fall back to admin orchestrator
        const orchestrator = this.getAdminOrchestrator();

        const makeTask = async <T>(
          task: AITask
        ): Promise<{ ok: boolean; value?: T; metadata: { provider: string } }> => {
          if (accountId) {
            const result = await this.aiRequestService.executeRequest({ accountId, task });
            if (!result.ok) return { ok: false, metadata: { provider: "none" } };
            return {
              ok: true,
              value: result.value.response as T,
              metadata: { provider: result.value.provider },
            };
          }
          return orchestrator.executeTask<T>(task);
        };

        const analyses = await Promise.allSettled([
          makeTask({ type: "analyze", data: { content, analysisType: "sentiment" } }),
          makeTask({ type: "analyze", data: { content, analysisType: "tone" } }),
          makeTask({ type: "analyze", data: { content, analysisType: "readability" } }),
          makeTask({ type: "analyze", data: { content, analysisType: "engagement" } }),
          ...(includeOptimization
            ? [
                makeTask({
                  type: "optimize",
                  data: { content, platform, ...(brandVoice && { brandVoice }) },
                }),
              ]
            : []),
          ...(includePrediction
            ? [makeTask({ type: "predict", data: { content, platform } })]
            : []),
          ...(includeVariations
            ? [
                makeTask({
                  type: "variations",
                  data: { content, variationType: "tone" as const, count: variationCount },
                }),
              ]
            : []),
        ]);

        const results: SmartAnalysisResult = {
          content,
          platform,
          analysis: {},
          metadata: { providersUsed: [], totalLatency: 0, timestamp: new Date().toISOString() },
        };

        if (analyses[0]?.status === "fulfilled" && analyses[0].value.ok) {
          results.analysis.sentiment = analyses[0].value.value;
          results.metadata.providersUsed.push(analyses[0].value.metadata.provider);
        }
        if (analyses[1]?.status === "fulfilled" && analyses[1].value.ok)
          results.analysis.tone = analyses[1].value.value;
        if (analyses[2]?.status === "fulfilled" && analyses[2].value.ok)
          results.analysis.readability = analyses[2].value.value;
        if (analyses[3]?.status === "fulfilled" && analyses[3].value.ok)
          results.analysis.engagement = analyses[3].value.value;

        let idx = 4;
        const optResult = analyses[idx];
        if (includeOptimization && optResult?.status === "fulfilled" && optResult.value.ok) {
          results.optimization = optResult.value.value;
        }
        if (includeOptimization) idx++;
        const predResult = analyses[idx];
        if (includePrediction && predResult?.status === "fulfilled" && predResult.value.ok) {
          results.prediction = predResult.value.value;
        }
        if (includePrediction) idx++;
        const varResult = analyses[idx];
        if (includeVariations && varResult?.status === "fulfilled" && varResult.value.ok) {
          results.variations = varResult.value.value;
        }

        return results;
      }
    );
  }
}
