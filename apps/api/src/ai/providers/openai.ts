/**
 * @file openai.ts
 * @description OpenAI provider adapter implementing the AIProvider interface for
 *              text and structured generation, embeddings, and image generation.
 * @layer infrastructure
 */
import OpenAI from "openai";
import {
  AIProvider,
  AIMessage,
  AIResponse,
  GenerationOptions,
  AIProviderConfig,
  ImageGenerationOptions,
  ImageGenerationResult,
  StructuredOutputSpec,
} from "../types.js";
import { logger } from "../../lib/logger.js";
import { toAIProviderError } from "./AIProviderError.js";

const aiLogger = logger.child({ module: "ai", provider: "openai" });

export class OpenAIProvider implements AIProvider {
  name = "openai" as const;
  readonly supportsEmbeddings = true;
  private client: OpenAI;
  private config: AIProviderConfig;

  constructor(config: AIProviderConfig) {
    this.config = config;
    this.client = new OpenAI({
      apiKey: config.apiKey,
      baseURL: config.baseUrl,
      timeout: config.timeout,
    });
  }

  /**
   * @method isAvailable
   * @description Checks that the OpenAI API answers by listing its models.
   * @returns `true` when the request succeeds, `false` when it fails for any reason
   */
  async isAvailable(): Promise<boolean> {
    try {
      await this.client.models.list();
      return true;
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "OpenAI availability check failed");
      return false;
    }
  }

  /**
   * @method generateText
   * @description Generates text through OpenAI chat completions, without streaming.
   * @param messages - Conversation messages
   * @param options - Generation options (model, maxTokens, temperature and the other sampling
   *   settings)
   * @returns The generated text, empty when the response carries none;
   *   it throws an `AIProviderError` when the request fails
   */
  async generateText(messages: AIMessage[], options: GenerationOptions = {}): Promise<string> {
    try {
      const response = await this.client.chat.completions.create({
        model: options.model || this.config.model || "gpt-4",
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
      });

      return response.choices[0]?.message?.content || "";
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "OpenAI generation failed");
      throw toAIProviderError("openai", error, "OpenAI generation failed");
    }
  }

  /**
   * @method generateStructured
   * @description Schema-validated generation via OpenAI native Structured
   *   Outputs (`response_format: json_schema`, `strict: true`). The model is
   *   constrained to the schema server-side; output is still routed through
   *   `spec.parse` so callers get a validated `T`, never unparsed text.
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
      const response = await this.client.chat.completions.create({
        model: options.model || this.config.model || "gpt-4",
        messages: messages.map((msg) => ({ role: msg.role, content: msg.content })),
        max_tokens: options.maxTokens || 1000,
        temperature: options.temperature ?? 0.7,
        response_format: {
          type: "json_schema",
          json_schema: {
            name: spec.name,
            ...(spec.description !== undefined && { description: spec.description }),
            schema: spec.jsonSchema,
            strict: true,
          },
        },
        stream: false,
      });

      const content = response.choices[0]?.message?.content ?? "";
      return spec.parse(JSON.parse(content));
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "OpenAI structured generation failed");
      throw toAIProviderError("openai", error, "OpenAI structured generation failed");
    }
  }

  /**
   * @method generateImage
   * @description Generates an image using OpenAI image generation from a text prompt.
   * @param options - Image generation options including prompt, size, quality, and style
   * @returns AIResponse containing the image URL and revised prompt on success
   */
  async generateImage(options: ImageGenerationOptions): Promise<AIResponse<ImageGenerationResult>> {
    const startTime = Date.now();
    try {
      const response = await this.client.images.generate({
        model: "dall-e-3",
        prompt: options.prompt,
        n: 1,
        size: options.size || "1024x1024",
        quality: options.quality || "standard",
        style: options.style || "vivid",
      });

      const responseData = response.data;
      const imageData = responseData?.[0];
      if (!imageData?.url) {
        return {
          ok: false,
          error: {
            code: "IMAGE_GENERATION_FAILED",
            message: "No image URL returned from OpenAI",
            provider: "openai",
            retryable: true,
            category: "recoverable",
          },
          metadata: {
            provider: "openai",
            model: "dall-e-3",
            tokensUsed: 0,
            latency: Date.now() - startTime,
            cached: false,
          },
        };
      }

      return {
        ok: true,
        value: {
          imageUrl: imageData.url,
          revisedPrompt: imageData.revised_prompt || options.prompt,
        },
        metadata: {
          provider: "openai",
          model: "dall-e-3",
          tokensUsed: 0,
          latency: Date.now() - startTime,
          cached: false,
        },
      };
    } catch (error: unknown) {
      aiLogger.error({ err: error }, "OpenAI image generation failed");
      return {
        ok: false,
        error: {
          code: "IMAGE_GENERATION_FAILED",
          message: error instanceof Error ? error.message : String(error),
          provider: "openai",
          retryable: true,
          category: "transient",
        },
        metadata: {
          provider: "openai",
          model: "dall-e-3",
          tokensUsed: 0,
          latency: Date.now() - startTime,
          cached: false,
        },
      };
    }
  }

  /**
   * @method generateEmbeddings
   * @description Generates dense vector embeddings for the input texts.
   *   Uses the OpenAI embeddings API with optional dimension truncation
   *   (Matryoshka-style) so vectors align with the project's uniform
   *   dimension across providers.
   * @param texts - One or more strings to embed.
   * @param options - Override the model or output dimensions.
   * @returns Array of embedding vectors, one per input text.
   */
  async generateEmbeddings(
    texts: string[],
    options: { model?: string; dimensions?: number } = {}
  ): Promise<number[][]> {
    const model = options.model ?? "text-embedding-3-small";
    const dimensions = options.dimensions ?? 768;
    const response = await this.client.embeddings.create({
      model,
      input: texts,
      dimensions,
    });
    return response.data.map((item) => item.embedding);
  }
}
