/**
 * @file AIContracts.ts
 * @description Domain-side contracts for the AI subsystem: the `AIProvider`
 *   port, the `AITask` type and the `AIResponse<T>` envelope, so that
 *   application-layer services (AiRequestService) can live in @core/ai
 *   without referencing infrastructure type modules.
 *
 *   Concrete provider implementations + SDK wiring stay in apps/api/src/ai/
 *   (OpenAI, Anthropic, Gemini, Perplexity) as adapters of the `AIProvider`
 *   port defined here.
 * @layer domain
 */

import type { AIMessage, GenerationOptions, StructuredOutputSpec } from "./AiServiceContract.js";
import type {
  ImageGenerationOptions,
  ImageGenerationResult,
} from "../repositories/ImageGenerationPort.js";

// ─── Provider port ──────────────────────────────────────────────────────────

export type AIProviderName = "openai" | "anthropic" | "perplexity" | "gemini";

export interface AIProvider {
  name: AIProviderName;
  isAvailable(): Promise<boolean>;
  generateText(messages: AIMessage[], options?: GenerationOptions): Promise<string>;
  /**
   * Schema-validated structured generation using the provider's NATIVE
   * structured-output capability (OpenAI json_schema, Anthropic tool-use,
   * Gemini responseSchema, Perplexity JSON mode). Output is always passed
   * through `spec.parse` so callers get a validated `T`, never unparsed text.
   */
  generateStructured<T>(
    messages: AIMessage[],
    spec: StructuredOutputSpec<T>,
    options?: GenerationOptions
  ): Promise<T>;
  generateImage?(options: ImageGenerationOptions): Promise<AIResponse<ImageGenerationResult>>;

  /**
   * Whether this provider exposes a native embeddings API.
   * Providers without native embeddings (Anthropic, Perplexity) declare
   * `false` and omit `generateEmbeddings`; the orchestrator falls back to
   * the next configured provider that supports them.
   */
  readonly supportsEmbeddings: boolean;
  /**
   * Optional embeddings generation. Implementations target a uniform
   * dimension (default 768) so vectors are comparable across providers
   * without re-embedding.
   */
  generateEmbeddings?(
    texts: string[],
    options?: { model?: string; dimensions?: number }
  ): Promise<number[][]>;
}

// ─── Task + response envelope ───────────────────────────────────────────────

export type AITask = {
  type: "generate";
  data: { messages: AIMessage[]; options?: GenerationOptions };
};

/** Classification of an AI provider failure used to drive retry / surface
 *  decisions.
 *  - `transient`     → 5xx, 429, network → retry with backoff
 *  - `recoverable`   → malformed response, schema parse fail → reformulate
 *  - `user-fixable`  → 4xx auth / validation → surface to user, no retry
 *  - `unexpected`    → panic / OOM → crash loudly, no retry */
export type AIErrorCategory = "transient" | "recoverable" | "user-fixable" | "unexpected";

export interface AIResponse<T = unknown> {
  ok: boolean;
  value?: T;
  error?: {
    code: string;
    message: string;
    provider: string;
    retryable: boolean;
    category: AIErrorCategory;
    /** Provider-supplied wait hint recovered from the `Retry-After` header
     *  (RFC 9110 §10.2.3). When present, the orchestrator pauses at least
     *  this long before retrying. */
    retryAfterMs?: number;
  };
  metadata: {
    provider: string;
    model: string;
    tokensUsed: number;
    latency: number;
    cached: boolean;
  };
}
