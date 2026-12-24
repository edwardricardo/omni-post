/**
 * @file gemini.ts
 * @description Google Gemini AI provider adapter implementing the AIProvider interface
 *              for text and structured generation, and embeddings.
 * @layer infrastructure
 */
import { GoogleGenAI } from "@google/genai";
import {
  AIProvider,
  AIMessage,
  GenerationOptions,
  AIProviderConfig,
  StructuredOutputSpec,
} from "../types.js";
import { logger } from "../../lib/logger.js";
import { toAIProviderError } from "./AIProviderError.js";

const aiLogger = logger.child({ module: "ai", provider: "gemini" });

export class GeminiProvider implements AIProvider {
  name = "gemini" as const;
  readonly supportsEmbeddings = true;
  private client: GoogleGenAI;
  private config: AIProviderConfig;

  constructor(config: AIProviderConfig) {
    this.config = config;
    this.client = new GoogleGenAI({ apiKey: config.apiKey });
  }

  /**
   * @method isAvailable
   * @description Checks that the Gemini API answers a minimal generation request.
   * @returns `true` when the answer carries text, `false` when it is empty or the request fails
   */
  async isAvailable(): Promise<boolean> {
    try {
      const result = await this.client.models.generateContent({
        model: this.config.model || "gemini-1.5-flash",
        contents: "Hi",
      });
      return !!result.text;
    } catch {
      return false;
    }
  }

  private convertMessagesToPrompt(messages: AIMessage[]): string {
    return messages
      .map((msg) => {
        switch (msg.role) {
          case "system":
            return `System: ${msg.content}`;
          case "user":
            return `User: ${msg.content}`;
          case "assistant":
            return `Assistant: ${msg.content}`;
          default:
            return msg.content;
        }
      })
      .join("\n\n");
  }

  /**
   * @method generateText
   * @description Generates text through the Gemini API, the messages joined into one prompt.
   * @param messages - Conversation messages
   * @param options - Generation options (model, maxTokens, temperature and the other sampling
   *   settings)
   * @returns The generated text, empty when the response carries none;
   *   it throws an `AIProviderError` when the request fails
   */
  async generateText(messages: AIMessage[], options: GenerationOptions = {}): Promise<string> {
    try {
      const prompt = this.convertMessagesToPrompt(messages);
      const result = await this.client.models.generateContent({
        model: options.model || this.config.model || "gemini-1.5-flash",
        contents: prompt,
        config: {
          maxOutputTokens: options.maxTokens || 1000,
          temperature: options.temperature || 0.7,
          topP: options.topP || 1,
        },
      });

      return result.text || "";
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Gemini generation failed");
      throw toAIProviderError("gemini", error, "Gemini generation failed");
    }
  }

  /**
   * @method generateStructured
   * @description Schema-validated generation via Gemini native structured
   *   output (`responseMimeType: "application/json"` + `responseSchema`).
   *   Output is routed through `spec.parse` so callers get a validated `T`,
   *   never raw text.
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
      const prompt = this.convertMessagesToPrompt(messages);
      const result = await this.client.models.generateContent({
        model: options.model || this.config.model || "gemini-1.5-flash",
        contents: prompt,
        config: {
          maxOutputTokens: options.maxTokens || 1000,
          temperature: options.temperature ?? 0.7,
          responseMimeType: "application/json",
          responseSchema: spec.jsonSchema,
        },
      });

      return spec.parse(JSON.parse(result.text || ""));
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "Gemini structured generation failed");
      throw toAIProviderError("gemini", error, "Gemini structured generation failed");
    }
  }

  /**
   * @method generateEmbeddings
   * @description Generates dense vector embeddings via the Gemini embedding
   *   API. Uses `outputDimensionality` so the output aligns with the
   *   project's uniform embedding dimension across providers.
   * @param texts - One or more strings to embed.
   * @param options - Override the model or output dimensions.
   * @returns Array of embedding vectors, one per input text.
   */
  async generateEmbeddings(
    texts: string[],
    options: { model?: string; dimensions?: number } = {}
  ): Promise<number[][]> {
    const model = options.model ?? "gemini-embedding-001";
    const outputDimensionality = options.dimensions ?? 768;
    const result = await this.client.models.embedContent({
      model,
      contents: texts,
      config: { outputDimensionality },
    });
    const embeddings = result.embeddings ?? [];
    return embeddings.map((entry) => entry.values ?? []);
  }
}
