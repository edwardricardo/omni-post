/**
 * @file perplexity.ts
 * @description Perplexity AI provider adapter implementing the AIProvider interface
 *              for text and structured generation.
 * @layer infrastructure
 */
import { guardedFetch } from "@packages/egress";
import {
  AIProvider,
  AIMessage,
  GenerationOptions,
  AIProviderConfig,
  StructuredOutputSpec,
} from "../types.js";
import { logger } from "../../lib/logger.js";
import { errorFromFetchResponse, toAIProviderError } from "./AIProviderError.js";

const aiLogger = logger.child({ module: "ai", provider: "perplexity" });

export class PerplexityProvider implements AIProvider {
  name = "perplexity" as const;
  readonly supportsEmbeddings = false;
  private config: AIProviderConfig;
  private baseUrl: string;

  constructor(config: AIProviderConfig) {
    this.config = config;
    this.baseUrl = config.baseUrl || "https://api.perplexity.ai";
  }

  /**
   * @method isAvailable
   * @description Checks that the Perplexity API answers a minimal chat request within ten seconds.
   * @returns `true` when the response status is a success, `false` otherwise
   */
  async isAvailable(): Promise<boolean> {
    try {
      const response = await guardedFetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: this.config.model || "llama-3.1-sonar-small-128k-online",
          messages: [{ role: "user", content: "Hi" }],
          max_tokens: 10,
        }),
        // Health check — short timeout (10s) per LLM provider docs.
        signal: AbortSignal.timeout(10_000),
      });

      return response.ok;
    } catch (_error: unknown) {
      aiLogger.error({ err: _error }, "Perplexity availability check failed");
      return false;
    }
  }

  /**
   * @method generateText
   * @description Generates text through Perplexity chat completions, without streaming, for up to two minutes.
   * @param messages - Conversation messages
   * @param options - Generation options (model, maxTokens, temperature and the other sampling
   *   settings)
   * @returns The generated text, empty when the response carries none;
   *   it throws an `AIProviderError` when the request fails
   */
  async generateText(messages: AIMessage[], options: GenerationOptions = {}): Promise<string> {
    try {
      const response = await guardedFetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: options.model || this.config.model || "llama-3.1-sonar-small-128k-online",
          messages: messages.map((msg) => ({
            role: msg.role,
            content: msg.content,
          })),
          max_tokens: options.maxTokens || 1000,
          temperature: options.temperature || 0.7,
          top_p: options.topP || 1,
          frequency_penalty: options.frequencyPenalty || 0,
          presence_penalty: options.presencePenalty || 0,
          stream: false,
        }),
        // LLM responses can be slow; 120s upper bound per Anthropic/OpenAI defaults.
        signal: AbortSignal.timeout(120_000),
      });

      if (!response.ok) {
        throw errorFromFetchResponse("perplexity", response, "Perplexity API error");
      }

      const data = await response.json();
      return data.choices[0]?.message?.content || "";
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Perplexity generation failed");
      throw toAIProviderError("perplexity", error, "Perplexity generation failed");
    }
  }

  /**
   * @method generateStructured
   * @description Schema-validated generation via Perplexity `response_format`
   *   JSON-schema mode. `spec.parse` is the authoritative validation gate, so
   *   even if the model drifts the caller still gets a validated `T` or a
   *   thrown error (mapped to Result at the port boundary) — never raw text.
   * @param messages - Conversation messages.
   * @param spec - Technology-free structured-output spec (name/schema/parse).
   * @param options - Generation options (model, tokens, temperature).
   * @returns The validated structured value `T`.
   */
  async generateStructured<T>(
    messages: AIMessage[],
    spec: StructuredOutputSpec<T>,
    options: GenerationOptions = {}
  ): Promise<T> {
    try {
      const response = await guardedFetch(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: options.model || this.config.model || "llama-3.1-sonar-small-128k-online",
          messages: messages.map((msg) => ({ role: msg.role, content: msg.content })),
          max_tokens: options.maxTokens || 1000,
          temperature: options.temperature ?? 0.7,
          response_format: {
            type: "json_schema",
            json_schema: { name: spec.name, schema: spec.jsonSchema },
          },
          stream: false,
        }),
        signal: AbortSignal.timeout(120_000),
      });

      if (!response.ok) {
        throw errorFromFetchResponse("perplexity", response, "Perplexity API error");
      }

      const data = await response.json();
      const content: string = data.choices?.[0]?.message?.content ?? "";
      return spec.parse(JSON.parse(content));
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Perplexity structured generation failed");
      throw toAIProviderError("perplexity", error, "Perplexity structured generation failed");
    }
  }
}
