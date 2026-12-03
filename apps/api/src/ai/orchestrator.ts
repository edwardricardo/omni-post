/**
 * @file orchestrator.ts
 * @description AI orchestrator that manages multiple LLM providers with load balancing,
 *   caching, usage tracking, and fallback strategies. Accepts providers via constructor
 *   injection — no module-level singleton.
 * @layer infrastructure
 */
import { createHash } from "node:crypto";
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";
import type { CachePort } from "@ports/core";
import {
  AIProvider,
  AITask,
  AIResponse,
  AITaskConfig,
  AIMessage,
  GenerationOptions,
  ContentAnalysis,
  ContentOptimization,
  PerformancePrediction,
  ImageGenerationOptions,
  ImageGenerationResult,
  StructuredOutputSpec,
} from "./types.js";
import { AppError } from "../lib/errors/AppError.js";
import { logger } from "../lib/logger.js";

const aiLogger = logger.child({ module: "ai" });
import { OpenAIProvider } from "./providers/openai.js";
import { PerplexityProvider } from "./providers/perplexity.js";
import { GeminiProvider } from "./providers/gemini.js";
import { AIProviderError } from "./providers/AIProviderError.js";
import { AICircuitBreaker } from "./providers/AICircuitBreaker.js";
import type { AIProviderName } from "@core/domain/ai/AIContracts.js";
import type { RateLimiterPort } from "@ports/core";
import { env } from "../config/env.js";
import { computeFullJitterDelayMs } from "../lib/retry/backoff.js";

const AI_RETRY_BASE_MS = 1000;
const AI_RETRY_CAP_MS = 30000;

/** Callback invoked after each successful AI request with token usage */
type TokenUsageCallback = (provider: string, tokens: number) => Promise<void>;

/**
 * Prompt template version embedded in cache keys. Bump when prompts change to
 * auto-orphan cached responses. Canon: amitkoth, AWS LLM caching — version
 * tokens prevent serving stale outputs after upgrades.
 */
const PROMPT_TEMPLATE_VERSION = "v1";

/**
 * Stable JSON stringify — sorts object keys recursively so semantically
 * equivalent inputs produce identical cache keys. Avoids the
 * `JSON.stringify({a,b}) !== JSON.stringify({b,a})` cache-miss footgun.
 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value as Record<string, unknown>).sort();
  const entries = keys.map(
    (k) => JSON.stringify(k) + ":" + stableStringify((value as Record<string, unknown>)[k])
  );
  return "{" + entries.join(",") + "}";
}

/**
 * Orchestrates requests to external AI providers with caching, rate limiting,
 * and automatic fallback. This class does NOT contain any proprietary ML logic;
 * it routes tasks to third-party LLM APIs (OpenAI, Gemini, Perplexity).
 */
export class AIOrchestrator {
  private providers: Map<string, AIProvider> = new Map();

  /**
   * @description Builds the orchestrator over the given providers.
   * @param providers - Pre-built provider map (use AIProviderFactory to create)
   * @param scheduler - The background task scheduler; the orchestrator registers no task on it
   * @param cache - Distributed cache port for AI response caching. L1+L2 tier
   *   handled by the underlying RedisCacheAdapter; cross-pod hit rate.
   * @param onTokensUsed - Optional callback invoked after each successful request
   * @param circuitBreaker - Skips a provider whose breaker is open, when given
   * @param rateLimiter - Skips a provider the limiter denies, when given
   */
  constructor(
    providers: Map<string, AIProvider>,
    private readonly scheduler: BackgroundTaskScheduler,
    private readonly cache: CachePort,
    private readonly onTokensUsed?: TokenUsageCallback,
    private readonly circuitBreaker?: AICircuitBreaker,
    private readonly rateLimiter?: RateLimiterPort
  ) {
    this.providers = providers;
  }

  /**
   * @method createFromEnv
   * @description Creates an orchestrator from environment variables: OpenAI, Perplexity and
   *   Gemini, each when its API key is set.
   * @deprecated Use AIProviderFactory + constructor injection instead.
   * @param scheduler - The background task scheduler handed to the orchestrator
   * @param cache - The cache port of the AI responses
   * @param circuitBreaker - Skips a provider whose breaker is open, when given
   * @param rateLimiter - Skips a provider the limiter denies, when given
   * @returns The orchestrator over the providers whose keys are configured
   */
  static createFromEnv(
    scheduler: BackgroundTaskScheduler,
    cache: CachePort,
    circuitBreaker?: AICircuitBreaker,
    rateLimiter?: RateLimiterPort
  ): AIOrchestrator {
    const providers = new Map<string, AIProvider>();

    if (env.OPENAI_API_KEY) {
      providers.set(
        "openai",
        new OpenAIProvider({
          apiKey: env.OPENAI_API_KEY,
          model: env.OPENAI_MODEL || "gpt-4",
          rateLimit: {
            requestsPerMinute: 500,
            tokensPerMinute: 200000,
            requestsPerDay: 10000,
            tokensPerDay: 2000000,
          },
          timeout: 30000,
          retries: 3,
        })
      );
    }

    if (env.PERPLEXITY_API_KEY) {
      providers.set(
        "perplexity",
        new PerplexityProvider({
          apiKey: env.PERPLEXITY_API_KEY,
          model: env.PERPLEXITY_MODEL || "llama-3.1-sonar-small-128k-online",
          baseUrl: "https://api.perplexity.ai",
          rateLimit: {
            requestsPerMinute: 20,
            tokensPerMinute: 20000,
            requestsPerDay: 500,
            tokensPerDay: 200000,
          },
          timeout: 30000,
          retries: 3,
        })
      );
    }

    if (env.GEMINI_API_KEY) {
      providers.set(
        "gemini",
        new GeminiProvider({
          apiKey: env.GEMINI_API_KEY,
          model: env.GEMINI_MODEL || "gemini-1.5-flash",
          rateLimit: {
            requestsPerMinute: 60,
            tokensPerMinute: 30000,
            requestsPerDay: 1500,
            tokensPerDay: 1000000,
          },
          timeout: 30000,
          retries: 3,
        })
      );
    }

    return new AIOrchestrator(providers, scheduler, cache, undefined, circuitBreaker, rateLimiter);
  }

  private getOptimalProvider(task: AITask): ("openai" | "perplexity" | "gemini")[] {
    // Define provider strengths for different tasks
    const providerStrengths = {
      generate: ["openai", "gemini", "perplexity"],
      analyze: ["openai", "gemini", "perplexity"],
      optimize: ["openai", "gemini", "perplexity"],
      predict: ["perplexity", "gemini", "openai"],
      variations: ["openai", "gemini", "perplexity"],
    };

    const preferredOrder = providerStrengths[task.type] || ["openai", "gemini", "perplexity"];

    // Filter by configured availability. Rate-limit gating happens per-attempt
    // in the execution loop via the RateLimiterPort, which can hint
    // retry-after; pre-filtering here would lose that signal.
    return preferredOrder.filter(
      (providerName): providerName is "openai" | "perplexity" | "gemini" =>
        this.providers.has(providerName)
    );
  }

  /**
   * Generate a deterministic cache key for a task. Canon: SHA-256 hash of
   * stable-stringified input + version tokens (prompt template, model). This
   * auto-orphans cached entries on prompt-template upgrade and tolerates
   * property-order/whitespace variations in the input.
   *
   * Refs: amitkoth, AWS LLM caching, Brenndoerfer.
   */
  private generateCacheKey(task: AITask): string {
    const normalized = stableStringify({
      type: task.type,
      data: task.data,
      promptTemplate: PROMPT_TEMPLATE_VERSION,
    });
    const hash = createHash("sha256").update(normalized).digest("hex");
    return `ai:${task.type}:${hash}`;
  }

  /**
   * Tags for an AI cache entry. Multi-tag canon (Brenndoerfer, oneuptime):
   * `ai` for nuclear admin clear, `ai:task:<type>` for type-targeted
   * invalidation, `ai:model:<id>` for model-targeted invalidation.
   */
  private cacheTags(task: AITask, modelId?: string): readonly string[] {
    const tags = ["ai", `ai:task:${task.type}`];
    if (modelId) tags.push(`ai:model:${modelId}`);
    return tags;
  }

  /**
   * @method executeTask
   * @description Answers a task from the cache when it holds the result; otherwise tries the
   *   providers in the task's preferred order, skipping one whose breaker is open, that the
   *   rate limiter denies or that is unavailable, retries a transient failure with jittered
   *   backoff, and caches the first success with its tags.
   * @param task - The generation, analysis, optimization, prediction or variations task
   * @param config - Cache and retry overrides: `cacheResults`, `cacheTTL` and `retryAttempts`
   * @returns The result with its provider metadata, or `ALL_PROVIDERS_FAILED` when no provider
   *   succeeds
   */
  async executeTask<T>(task: AITask, config?: Partial<AITaskConfig>): Promise<AIResponse<T>> {
    const startTime = Date.now();
    const cacheKey = this.generateCacheKey(task);

    // Check cache first
    if (config?.cacheResults !== false) {
      const cachedResult = await this.cache.get<T>(cacheKey);
      if (cachedResult !== null) {
        return {
          ok: true,
          value: cachedResult,
          metadata: {
            provider: "cache",
            model: "cached",
            tokensUsed: 0,
            latency: Date.now() - startTime,
            cached: true,
          },
        };
      }
    }

    const providerOrder = this.getOptimalProvider(task);
    const maxRetries = config?.retryAttempts || 3;

    for (const providerName of providerOrder) {
      const provider = this.providers.get(providerName);
      if (!provider) continue;

      // Check circuit breaker (optional — production always injects it; unit
      // tests that don't exercise breaker behaviour omit it).
      if (this.circuitBreaker && !this.circuitBreaker.canExecute(providerName as AIProviderName)) {
        aiLogger.warn(
          {
            provider: providerName,
            circuitState: this.circuitBreaker.getState(providerName as AIProviderName),
          },
          "Circuit breaker open, skipping provider"
        );
        continue;
      }

      // Check rate limits (optional — production always injects the limiter;
      // unit tests that don't exercise throttling omit it).
      if (this.rateLimiter) {
        const decision = await this.rateLimiter.tryConsume(providerName);
        if (!decision.allowed) {
          aiLogger.warn(
            { provider: providerName, retryAfterMs: decision.retryAfterMs },
            "Rate limit exceeded, trying next provider"
          );
          continue;
        }
      }

      // Check provider availability
      if (!(await provider.isAvailable())) {
        aiLogger.warn({ provider: providerName }, "Provider not available, trying next provider");
        continue;
      }

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          const taskStartTime = Date.now();
          let result: T;

          // Execute the task based on type
          switch (task.type) {
            case "generate":
              result = (await provider.generateText(task.data.messages, task.data.options)) as T;
              break;

            case "analyze":
              result = (await provider.analyzeContent(
                task.data.content,
                task.data.analysisType
              )) as T;
              break;

            case "optimize":
              result = (await provider.optimizeContent(
                task.data.content,
                task.data.platform,
                task.data.brandVoice
              )) as T;
              break;

            case "predict":
              result = (await provider.predictPerformance(
                task.data.content,
                task.data.platform,
                task.data.historicalData
              )) as T;
              break;

            case "variations":
              result = (await provider.generateVariations(
                task.data.content,
                task.data.variationType,
                task.data.count
              )) as T;
              break;

            default:
              throw AppError.badRequest(
                `Unknown task type: ${(task as Record<string, unknown>).type}`
              );
          }

          const latency = Date.now() - taskStartTime;
          const estimatedTokens = typeof result === "string" ? result.length / 4 : 1000;

          this.circuitBreaker?.recordSuccess(providerName as AIProviderName);

          // Cache the result. TTL canon: default 1h for stable LLM outputs;
          // override via cacheTTL only for time-sensitive tasks. Tags allow
          // targeted invalidation through the administrator's
          // POST /cache/invalidate: `ai` drops every entry, `ai:model:<id>`
          // the entries of one model after an upgrade.
          if (config?.cacheResults !== false) {
            const ttlMs = config?.cacheTTL ?? 3_600_000;
            const ttlSeconds = Math.max(1, Math.floor(ttlMs / 1000));
            await this.cache.set(cacheKey, result, {
              ttlSeconds,
              tags: this.cacheTags(task, provider.name),
            });
          }

          const response: AIResponse<T> = {
            ok: true,
            value: result,
            metadata: {
              provider: providerName,
              model: provider.name,
              tokensUsed: estimatedTokens,
              latency,
              cached: false,
            },
          };

          // Track token usage via callback (never throws)
          if (this.onTokensUsed && estimatedTokens > 0) {
            await this.onTokensUsed(providerName, estimatedTokens).catch((err) =>
              aiLogger.warn({ err }, "Failed to track token usage")
            );
          }

          return response;
        } catch (error: unknown) {
          this.circuitBreaker?.recordFailure(providerName as AIProviderName);

          const isProviderError = error instanceof AIProviderError;
          const retryAfterMs = isProviderError ? error.retryAfterMs : undefined;
          const category = isProviderError ? error.category : "transient";

          aiLogger.error(
            {
              err: error,
              attempt: attempt + 1,
              provider: providerName,
              statusCode: isProviderError ? error.statusCode : undefined,
              category,
              retryAfterMs,
            },
            "AI provider attempt failed"
          );

          if (category !== "transient" || attempt === maxRetries - 1) {
            // Non-transient (user-fixable / recoverable / unexpected) or last
            // attempt — fall through to next provider.
            break;
          }

          const jitterDelayMs = computeFullJitterDelayMs(attempt, {
            baseMs: AI_RETRY_BASE_MS,
            capMs: AI_RETRY_CAP_MS,
          });
          const delayMs = Math.max(retryAfterMs ?? 0, jitterDelayMs);
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    // All providers failed
    return {
      ok: false,
      error: {
        code: "ALL_PROVIDERS_FAILED",
        message: "All AI providers failed to complete the task",
        provider: "none",
        retryable: true,
        category: "transient",
      },
      metadata: {
        provider: "none",
        model: "none",
        tokensUsed: 0,
        latency: Date.now() - startTime,
        cached: false,
      },
    };
  }

  /**
   * @method generateContent
   * @description Runs a generation task through `executeTask`.
   * @param messages - Conversation messages
   * @param options - Generation options (model, tokens, temperature)
   * @returns The generated text, or the all-failed error
   */
  async generateContent(
    messages: AIMessage[],
    options?: GenerationOptions
  ): Promise<AIResponse<string>> {
    return this.executeTask<string>({
      type: "generate",
      data: { messages, ...(options !== undefined && { options }) },
    });
  }

  /**
   * @method generateStructured
   * @description Schema-validated structured generation with the same
   *   provider-selection, rate-limit, availability, retry/backoff, metrics and
   *   cache semantics as `executeTask`, but routed to each provider's NATIVE
   *   structured-output capability via `provider.generateStructured`. The
   *   cache key is derived ONLY from serializable spec fields (name +
   *   jsonSchema) + messages + options — never `spec.parse` (a function).
   * @param messages - Conversation messages.
   * @param spec - Technology-free structured-output spec (name/schema/parse).
   * @param options - Generation options (model, tokens, temperature).
   * @param config - Cache/retry overrides (same shape as `executeTask`).
   * @returns AIResponse with the validated value `T`, or an all-failed error.
   */
  async generateStructured<T>(
    messages: AIMessage[],
    spec: StructuredOutputSpec<T>,
    options?: GenerationOptions,
    config?: Partial<AITaskConfig>
  ): Promise<AIResponse<T>> {
    const startTime = Date.now();
    const normalized = stableStringify({
      kind: "structured",
      name: spec.name,
      jsonSchema: spec.jsonSchema,
      messages,
      ...(options !== undefined && { options }),
      promptTemplate: PROMPT_TEMPLATE_VERSION,
    });
    const cacheKey = `ai:structured:${createHash("sha256").update(normalized).digest("hex")}`;

    if (config?.cacheResults !== false) {
      const cachedResult = await this.cache.get<T>(cacheKey);
      if (cachedResult !== null) {
        return {
          ok: true,
          value: cachedResult,
          metadata: {
            provider: "cache",
            model: "cached",
            tokensUsed: 0,
            latency: Date.now() - startTime,
            cached: true,
          },
        };
      }
    }

    const providerOrder = this.getOptimalProvider({
      type: "generate",
      data: { messages, ...(options !== undefined && { options }) },
    });
    const maxRetries = config?.retryAttempts || 3;

    for (const providerName of providerOrder) {
      const provider = this.providers.get(providerName);
      if (!provider) continue;

      if (this.rateLimiter) {
        const decision = await this.rateLimiter.tryConsume(providerName);
        if (!decision.allowed) {
          aiLogger.warn(
            { provider: providerName, retryAfterMs: decision.retryAfterMs },
            "Rate limit exceeded, trying next provider"
          );
          continue;
        }
      }

      if (!(await provider.isAvailable())) {
        aiLogger.warn({ provider: providerName }, "Provider not available, trying next provider");
        continue;
      }

      for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
          const taskStartTime = Date.now();
          const value = await provider.generateStructured<T>(messages, spec, options);
          const latency = Date.now() - taskStartTime;
          const estimatedTokens = 1000;

          if (config?.cacheResults !== false) {
            const ttlMs = config?.cacheTTL ?? 3_600_000;
            const ttlSeconds = Math.max(1, Math.floor(ttlMs / 1000));
            await this.cache.set(cacheKey, value, {
              ttlSeconds,
              tags: ["ai", "ai:task:structured", `ai:model:${provider.name}`],
            });
          }

          if (this.onTokensUsed && estimatedTokens > 0) {
            await this.onTokensUsed(providerName, estimatedTokens).catch((err) =>
              aiLogger.warn({ err }, "Failed to track token usage")
            );
          }

          return {
            ok: true,
            value,
            metadata: {
              provider: providerName,
              model: provider.name,
              tokensUsed: estimatedTokens,
              latency,
              cached: false,
            },
          };
        } catch (_error: unknown) {
          aiLogger.error(
            { err: _error, attempt: attempt + 1, provider: providerName },
            "AI structured provider attempt failed"
          );
          if (attempt === maxRetries - 1) break;
          await new Promise((resolve) => setTimeout(resolve, Math.pow(2, attempt) * 1000));
        }
      }
    }

    return {
      ok: false,
      error: {
        code: "ALL_PROVIDERS_FAILED",
        message: "All AI providers failed to complete the structured task",
        provider: "none",
        retryable: true,
        category: "transient",
      },
      metadata: {
        provider: "none",
        model: "none",
        tokensUsed: 0,
        latency: Date.now() - startTime,
        cached: false,
      },
    };
  }

  /**
   * @method generateEmbeddings
   * @description Generates dense vector embeddings via the first available
   *   provider that declares `supportsEmbeddings`. Order is governed by
   *   `EMBEDDINGS_PROVIDER_PREFERENCE` (default `openai,gemini`). Providers
   *   without embeddings (Anthropic, Perplexity) are skipped.
   * @param texts - One or more strings to embed.
   * @param options - Override the model or dimensions (default 768).
   * @returns AIResponse with the embedding matrix (`texts.length × dim`).
   */
  async generateEmbeddings(
    texts: string[],
    options?: { model?: string; dimensions?: number }
  ): Promise<AIResponse<number[][]>> {
    const startTime = Date.now();
    const preference = env.EMBEDDINGS_PROVIDER_PREFERENCE.split(",")
      .map((name) => name.trim().toLowerCase())
      .filter((name) => name.length > 0);

    for (const providerName of preference) {
      const provider = this.providers.get(providerName);
      if (!provider || !provider.supportsEmbeddings || !provider.generateEmbeddings) {
        continue;
      }

      if (this.rateLimiter) {
        const decision = await this.rateLimiter.tryConsume(providerName);
        if (!decision.allowed) {
          aiLogger.warn(
            { provider: providerName, retryAfterMs: decision.retryAfterMs },
            "Embeddings rate limit exceeded, trying next"
          );
          continue;
        }
      }

      if (!(await provider.isAvailable())) {
        aiLogger.warn({ provider: providerName }, "Embeddings provider unavailable, trying next");
        continue;
      }

      try {
        const taskStart = Date.now();
        const vectors = await provider.generateEmbeddings(texts, options);
        const latency = Date.now() - taskStart;

        return {
          ok: true,
          value: vectors,
          metadata: {
            provider: providerName,
            model: options?.model ?? `${providerName}-embeddings`,
            tokensUsed: texts.length,
            latency,
            cached: false,
          },
        };
      } catch (error: unknown) {
        aiLogger.error(
          { err: error, provider: providerName },
          "Embeddings provider attempt failed"
        );
      }
    }

    return {
      ok: false,
      error: {
        code: "ALL_PROVIDERS_FAILED",
        message:
          "All embeddings providers failed (no provider supports embeddings or all unavailable)",
        provider: "none",
        retryable: true,
        category: "transient",
      },
      metadata: {
        provider: "none",
        model: "none",
        tokensUsed: 0,
        latency: Date.now() - startTime,
        cached: false,
      },
    };
  }

  /**
   * @method analyzeContent
   * @description Runs an analysis task through `executeTask`.
   * @param content - The text to analyze
   * @param analysisType - Sentiment, tone, readability or engagement
   * @returns The analysis of that type, or the all-failed error
   */
  async analyzeContent(
    content: string,
    analysisType: "sentiment" | "tone" | "readability" | "engagement"
  ): Promise<AIResponse<Partial<ContentAnalysis>>> {
    return this.executeTask<Partial<ContentAnalysis>>({
      type: "analyze",
      data: { content, analysisType },
    });
  }

  /**
   * @method optimizeContent
   * @description Runs an optimization task through `executeTask`.
   * @param content - The text to optimize
   * @param platform - The platform it is optimized for
   * @param brandVoice - The brand voice the optimization keeps, when one is set
   * @returns The optimized text with its changes, or the all-failed error
   */
  async optimizeContent(
    content: string,
    platform: string,
    brandVoice?: string
  ): Promise<AIResponse<ContentOptimization>> {
    return this.executeTask<ContentOptimization>({
      type: "optimize",
      data: {
        content,
        platform,
        ...(brandVoice && { brandVoice }),
      },
    });
  }

  /**
   * @method predictPerformance
   * @description Runs a performance estimation task through `executeTask`.
   * @param content - The text whose performance is estimated
   * @param platform - The platform it would be published on
   * @param historicalData - Past performance rows the estimate may draw on
   * @returns The estimate, or the all-failed error
   */
  async predictPerformance(
    content: string,
    platform: string,
    historicalData?: Record<string, unknown>[]
  ): Promise<AIResponse<PerformancePrediction>> {
    return this.executeTask<PerformancePrediction>({
      type: "predict",
      data: {
        content,
        platform,
        ...(historicalData && { historicalData }),
      },
    });
  }

  /**
   * @method generateVariations
   * @description Runs a variations task through `executeTask`.
   * @param content - The text the variations start from
   * @param variationType - Whether the variations change the tone, the length or the audience
   * @param count - How many variations to ask for
   * @returns The variations, or the all-failed error
   */
  async generateVariations(
    content: string,
    variationType: "tone" | "length" | "audience",
    count: number
  ): Promise<AIResponse<string[]>> {
    return this.executeTask<string[]>({
      type: "variations",
      data: { content, variationType, count },
    });
  }

  /**
   * @method generateImage
   * @description Generates an image by delegating to the first available provider
   *              that supports OpenAI image generation.
   * @param options - Image generation options
   * @returns AIResponse with the generated image URL and revised prompt
   */
  async generateImage(options: ImageGenerationOptions): Promise<AIResponse<ImageGenerationResult>> {
    const startTime = Date.now();

    // Find a provider that supports image generation
    const providerNames = ["openai"] as const;
    for (const name of providerNames) {
      const provider = this.providers.get(name);
      if (!provider || !provider.generateImage) continue;

      if (this.rateLimiter) {
        const decision = await this.rateLimiter.tryConsume(name);
        if (!decision.allowed) {
          aiLogger.warn(
            { provider: name, retryAfterMs: decision.retryAfterMs },
            "Rate limit exceeded for image generation"
          );
          continue;
        }
      }

      const result = await provider.generateImage(options);
      return result;
    }

    return {
      ok: false,
      error: {
        code: "NO_IMAGE_PROVIDER",
        message: "No AI provider available for image generation",
        provider: "none",
        retryable: false,
        category: "unexpected",
      },
      metadata: {
        provider: "none",
        model: "none",
        tokensUsed: 0,
        latency: Date.now() - startTime,
        cached: false,
      },
    };
  }
}

// Legacy singleton removed — use DI container with AIOrchestrator.createFromEnv() or AiRequestService
