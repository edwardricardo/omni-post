/**
 * @file types.test.ts
 * @description Tests for AITypes - Message Structure
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
import type {
  AIMessage,
  GenerationOptions,
  AIProvider,
  AIProviderConfig,
  AITaskConfig,
  RateLimitConfig,
  AITask,
  AIResponse,
} from "../../../src/ai/types.js";

describe("AITypes - Message Structure", () => {
  it("should validate AIMessage with system role", () => {
    const message: AIMessage = {
      role: "system",
      content: "You are a helpful assistant",
    };

    expect(message.role).toBe("system");
    expect(message.content).toBe("You are a helpful assistant");
  });

  it("should validate AIMessage with user role", () => {
    const message: AIMessage = {
      role: "user",
      content: "Hello, how are you?",
    };

    expect(message.role).toBe("user");
    expect(message.content).toBe("Hello, how are you?");
  });

  it("should validate AIMessage with assistant role", () => {
    const message: AIMessage = {
      role: "assistant",
      content: "I'm doing well, thank you!",
    };

    expect(message.role).toBe("assistant");
    expect(message.content).toBe("I'm doing well, thank you!");
  });
});

describe("AITypes - Generation Options", () => {
  it("should validate GenerationOptions with all fields", () => {
    const options: GenerationOptions = {
      model: "gpt-4",
      maxTokens: 1000,
      temperature: 0.7,
      topP: 0.9,
      frequencyPenalty: 0.5,
      presencePenalty: 0.3,
      stream: false,
      timeout: 30000,
    };

    expect(options.model).toBe("gpt-4");
    expect(options.maxTokens).toBe(1000);
    expect(options.temperature).toBe(0.7);
    expect(options.topP).toBe(0.9);
    expect(options.frequencyPenalty).toBe(0.5);
    expect(options.presencePenalty).toBe(0.3);
    expect(options.stream).toBe(false);
    expect(options.timeout).toBe(30000);
  });

  it("should validate GenerationOptions with minimal fields", () => {
    const options: GenerationOptions = {
      temperature: 0.5,
    };

    expect(options.temperature).toBe(0.5);
  });

  it("should allow empty GenerationOptions", () => {
    const options: GenerationOptions = {};
    expect(options).toStrictEqual({});
  });
});

describe("AITypes - Provider Config Structure", () => {
  it("should validate complete AIProviderConfig", () => {
    const config: AIProviderConfig = {
      apiKey: "test-api-key",
      baseUrl: "https://api.example.com",
      model: "gpt-4",
      rateLimit: {
        requestsPerMinute: 60,
        tokensPerMinute: 100000,
        requestsPerDay: 1000,
        tokensPerDay: 1000000,
      },
      timeout: 30000,
      retries: 3,
    };

    expect(config.apiKey).toBe("test-api-key");
    expect(config.baseUrl).toBe("https://api.example.com");
    expect(config.model).toBe("gpt-4");
    expect(config.rateLimit.requestsPerMinute).toBe(60);
    expect(config.timeout).toBe(30000);
    expect(config.retries).toBe(3);
  });

  it("should validate RateLimitConfig structure", () => {
    const rateLimit: RateLimitConfig = {
      requestsPerMinute: 60,
      tokensPerMinute: 100000,
      requestsPerDay: 1000,
      tokensPerDay: 1000000,
    };

    expect(rateLimit.requestsPerMinute).toBe(60);
    expect(rateLimit.tokensPerMinute).toBe(100000);
    expect(rateLimit.requestsPerDay).toBe(1000);
    expect(rateLimit.tokensPerDay).toBe(1000000);
  });
});

describe("AITypes - Task Configuration", () => {
  it("should validate AITaskConfig with all providers", () => {
    const config: AITaskConfig = {
      primaryProvider: "openai",
      fallbackProviders: ["anthropic", "perplexity", "gemini"],
      retryAttempts: 3,
      timeout: 30000,
      cacheResults: true,
      cacheTTL: 3600,
    };

    expect(config.primaryProvider).toBe("openai");
    expect(config.fallbackProviders.length).toBe(3);
    expect(config.retryAttempts).toBe(3);
    expect(config.cacheResults).toBe(true);
  });

  it("should validate provider names", () => {
    const providers: Array<AIProvider["name"]> = ["openai", "anthropic", "perplexity", "gemini"];

    expect(providers.length).toBe(4);
    expect(providers.includes("openai")).toBeTruthy();
    expect(providers.includes("anthropic")).toBeTruthy();
    expect(providers.includes("perplexity")).toBeTruthy();
    expect(providers.includes("gemini")).toBeTruthy();
  });
});

describe("AITypes - AI Tasks", () => {
  it("should validate generate task", () => {
    const task: AITask = {
      type: "generate",
      data: {
        messages: [{ role: "user", content: "Test" }],
        options: { temperature: 0.7 },
      },
    };

    expect(task.type).toBe("generate");
    expect(task.data.messages).toBeTruthy();
  });
});

describe("AITypes - AI Response", () => {
  it("should validate successful AIResponse", () => {
    const response: AIResponse<string> = {
      ok: true,
      value: "Generated text response",
      metadata: {
        provider: "openai",
        model: "gpt-4",
        tokensUsed: 150,
        latency: 250,
        cached: false,
      },
    };

    expect(response.ok).toBe(true);
    expect(response.value).toBe("Generated text response");
    expect(response.metadata.provider).toBe("openai");
    expect(response.metadata.cached).toBe(false);
  });

  it("should validate failed AIResponse with error", () => {
    const response: AIResponse = {
      ok: false,
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: "Rate limit exceeded, please try again later",
        provider: "openai",
        retryable: true,
      },
      metadata: {
        provider: "openai",
        model: "gpt-4",
        tokensUsed: 0,
        latency: 100,
        cached: false,
      },
    };

    expect(response.ok).toBe(false);
    expect(response.error?.code).toBe("RATE_LIMIT_EXCEEDED");
    expect(response.error?.retryable).toBe(true);
  });

  it("should validate cached response", () => {
    const response: AIResponse<string> = {
      ok: true,
      value: "Cached text response",
      metadata: {
        provider: "gemini",
        model: "gemini-1.5-flash",
        tokensUsed: 0,
        latency: 5,
        cached: true,
      },
    };

    expect(response.ok).toBe(true);
    expect(response.metadata.cached).toBe(true);
    expect(response.metadata.latency).toBe(5);
  });

  it("should validate non-retryable error", () => {
    const error = {
      code: "INVALID_API_KEY",
      message: "Authentication failed",
      provider: "perplexity",
      retryable: false,
    };

    expect(error.retryable).toBe(false);
  });
});
