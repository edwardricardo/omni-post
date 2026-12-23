/**
 * @file anthropic.ts
 * @description Anthropic provider adapter implementing the AIProvider interface.
 *   Supports Claude models for text and structured generation. The Messages API refuses a
 *   request that carries a sampling setting, so `GenerationOptions.temperature` is not read here.
 * @layer infrastructure
 */
import Anthropic from "@anthropic-ai/sdk";
import type {
  AIProvider,
  AIMessage,
  GenerationOptions,
  AIProviderConfig,
  StructuredOutputSpec,
} from "../types.js";
import { logger } from "../../lib/logger.js";
import { AIProviderError, toAIProviderError } from "./AIProviderError.js";

const aiLogger = logger.child({ module: "ai", provider: "anthropic" });

/**
 * @class AnthropicProvider
 * @description Anthropic (Claude) provider for AI content operations.
 */
export class AnthropicProvider implements AIProvider {
  name = "anthropic" as const;
  readonly supportsEmbeddings = false;
  private client: Anthropic;
  private config: AIProviderConfig;

  constructor(config: AIProviderConfig) {
    this.config = config;
    this.client = new Anthropic({
      apiKey: config.apiKey,
      timeout: config.timeout,
      // Off, so the SDK adds no trace headers to what is sent to Anthropic.
      openTelemetry: false,
    });
  }

  /**
   * @method isAvailable
   * @description Checks if the Anthropic API is reachable.
   * @returns `true` when a minimal request succeeds, `false` when it fails for any reason
   */
  async isAvailable(): Promise<boolean> {
    try {
      await this.client.messages.create({
        model: this.config.model || "claude-sonnet-4-6",
        max_tokens: 5,
        messages: [{ role: "user", content: "ping" }],
      });
      return true;
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Anthropic availability check failed");
      return false;
    }
  }

  /**
   * @method generateText
   * @description Generates text using Claude messages API.
   * @param messages - Conversation messages
   * @param options - Generation options (model, maxTokens)
   * @returns Generated text string
   */
  async generateText(messages: AIMessage[], options: GenerationOptions = {}): Promise<string> {
    try {
      const systemMessage = messages.find((m) => m.role === "system");
      const userMessages = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

      const response = await this.client.messages.create({
        model: options.model || this.config.model || "claude-sonnet-4-6",
        max_tokens: options.maxTokens || 1000,
        ...(systemMessage && { system: systemMessage.content }),
        messages: userMessages,
      });

      const textBlock = response.content.find((b) => b.type === "text");
      return textBlock?.text ?? "";
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Anthropic generation failed");
      throw toAIProviderError("anthropic", error, "Anthropic generation failed");
    }
  }

  /**
   * @method generateStructured
   * @description Schema-validated generation via Claude forced tool-use: the
   *   schema is registered as a single tool and `tool_choice` forces it, so
   *   Claude returns structured `input` matching the schema. Output is routed
   *   through `spec.parse` so callers get a validated `T`, never raw text.
   * @param messages - Conversation messages.
   * @param spec - Technology-free structured-output spec (name/schema/parse).
   * @param options - Generation options (model, tokens).
   * @returns The validated structured value `T`.
   */
  async generateStructured<T>(
    messages: AIMessage[],
    spec: StructuredOutputSpec<T>,
    options: GenerationOptions = {}
  ): Promise<T> {
    try {
      const systemMessage = messages.find((m) => m.role === "system");
      const userMessages = messages
        .filter((m) => m.role !== "system")
        .map((m) => ({ role: m.role as "user" | "assistant", content: m.content }));

      const response = await this.client.messages.create({
        model: options.model || this.config.model || "claude-sonnet-4-6",
        max_tokens: options.maxTokens || 1000,
        ...(systemMessage && { system: systemMessage.content }),
        messages: userMessages,
        tools: [
          {
            name: spec.name,
            ...(spec.description !== undefined && { description: spec.description }),
            input_schema: spec.jsonSchema as Anthropic.Tool.InputSchema,
          },
        ],
        tool_choice: { type: "tool", name: spec.name },
      });

      const toolUse = response.content.find((b) => b.type === "tool_use");
      if (!toolUse || toolUse.type !== "tool_use") {
        throw new AIProviderError(
          "anthropic",
          "MALFORMED_RESPONSE",
          "Anthropic returned no tool_use block for structured output",
          { retryable: false, category: "recoverable" }
        );
      }
      return spec.parse(toolUse.input);
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Anthropic structured generation failed");
      throw toAIProviderError("anthropic", error, "Anthropic structured generation failed");
    }
  }
}
