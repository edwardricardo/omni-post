/**
 * @file aiService.ts
 * @description High-level AI service providing content generation, structured
 *   generation, embeddings and images. Delegates to AiRequestService for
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

/**
 * @class AIService
 * @description Orchestrates content generation via external AI providers.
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
}
