/**
 * @file openai.generation.test.ts
 * @description Tests for OpenAIProvider - Text Generation
 * @layer infrastructure
 */
import { describe, it, beforeEach, vi, expect } from "vitest";
import { OpenAIProvider } from "../../../src/ai/providers/openai.js";
import type { AIMessage, GenerationOptions } from "../../../src/ai/types.js";
import { mockConfig } from "./openai.test-helpers.js";

function makeOpenAIMockClient(createFn: (...args: any[]) => any) {
  return { chat: { completions: { create: createFn } } };
}

describe("OpenAIProvider - Text Generation", () => {
  let provider: OpenAIProvider;

  beforeEach(() => {
    provider = new OpenAIProvider(mockConfig);
  });

  it("should generate text with default options", async (_t) => {
    const createFn = vi.fn(async () => ({
      choices: [{ message: { content: "Hello! How can I help you today?" } }],
    }));
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Generate a greeting" }];
    const result = await provider.generateText(messages);
    expect(result).toBe("Hello! How can I help you today?");
  });

  it("should use custom model from options", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.model).toBe("gpt-4-turbo");
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const options: GenerationOptions = { model: "gpt-4-turbo" };
    await provider.generateText(messages, options);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should use custom maxTokens from options", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.max_tokens).toBe(500);
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const options: GenerationOptions = { maxTokens: 500 };
    await provider.generateText(messages, options);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should use custom temperature from options", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.temperature).toBe(0.9);
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const options: GenerationOptions = { temperature: 0.9 };
    await provider.generateText(messages, options);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should use custom topP from options", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.top_p).toBe(0.95);
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const options: GenerationOptions = { topP: 0.95 };
    await provider.generateText(messages, options);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should use custom frequency penalty from options", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.frequency_penalty).toBe(0.5);
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const options: GenerationOptions = { frequencyPenalty: 0.5 };
    await provider.generateText(messages, options);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should use custom presence penalty from options", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.presence_penalty).toBe(0.3);
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const options: GenerationOptions = { presencePenalty: 0.3 };
    await provider.generateText(messages, options);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should properly map message roles", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.messages.length).toBe(3);
      expect(params.messages[0].role).toBe("system");
      expect(params.messages[1].role).toBe("user");
      expect(params.messages[2].role).toBe("assistant");
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [
      { role: "system", content: "You are helpful" },
      { role: "user", content: "Hello" },
      { role: "assistant", content: "Hi there!" },
    ];
    await provider.generateText(messages);
    expect(createFn.mock.calls.length).toBe(1);
  });

  it("should return empty string when response has no content", async (_t) => {
    const createFn = vi.fn(async () => ({ choices: [{ message: {} }] }));
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    const result = await provider.generateText(messages);
    expect(result).toBe("");
  });

  it("should throw error on API failure", async (_t) => {
    const createFn = vi.fn(async () => {
      throw new Error("API Error");
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    await expect(provider.generateText(messages)).rejects.toThrow(/OpenAI generation failed/);
  });

  it("should disable streaming by default", async (_t) => {
    const createFn = vi.fn(async (params: any) => {
      expect(params.stream).toBe(false);
      return { choices: [{ message: { content: "Response" } }] };
    });
    const mockClient = makeOpenAIMockClient(createFn);
    // @ts-ignore
    provider.client = mockClient;

    const messages: AIMessage[] = [{ role: "user", content: "Test" }];
    await provider.generateText(messages);
    expect(createFn.mock.calls.length).toBe(1);
  });
});
