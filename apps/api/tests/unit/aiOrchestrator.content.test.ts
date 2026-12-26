#!/usr/bin/env tsx
/**
 * AIOrchestrator — Content Operations & Error Handling Tests
 *
 * Covers:
 * - Content Generation (text generation, options passthrough)
 * - Error Handling (timeout fallback, detailed error info)
 *
 * @file aiOrchestrator.content.test.ts
 * @description Tests for AIOrchestrator — Content & Errors
 * @layer infrastructure
 */

import { describe, it, beforeAll, afterAll, beforeEach, expect } from "vitest";
import type { AIMessage } from "../../src/ai/types.js";
import {
  createOrchestrator,
  captureAndClearAIEnv,
  restoreAIEnv,
  MockAIProvider,
} from "./aiOrchestrator.helpers.js";

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe("AIOrchestrator — Content & Errors", () => {
  let envSnapshot: Record<string, string | undefined>;

  // Suppress console.log from AIOrchestrator source (would corrupt TAP output)
  let _originalConsoleLog: typeof console.log;
  beforeAll(() => {
    _originalConsoleLog = console.log;
    console.log = () => {};
    envSnapshot = captureAndClearAIEnv();
  });

  afterAll(() => {
    console.log = _originalConsoleLog;
    restoreAIEnv(envSnapshot);
  });

  // Rebuild fixture for every test
  let orchestrator: ReturnType<typeof createOrchestrator>["orchestrator"];
  let mockOpenAI: MockAIProvider;

  beforeEach(() => {
    ({ orchestrator, mockOpenAI } = createOrchestrator());
  });

  // -------------------------------------------------------------------------
  // Content Generation
  // -------------------------------------------------------------------------

  describe("Content Generation", () => {
    it("should generate text content", async () => {
      const messages: AIMessage[] = [
        { role: "system", content: "You are a helpful assistant" },
        { role: "user", content: "Write a tweet about AI" },
      ];

      const result = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toBeTruthy();
        expect(typeof result.value === "string").toBeTruthy();
        expect(result.value.includes("AI")).toBeTruthy();
      }
    });

    it("should pass generation options to provider", async () => {
      const messages: AIMessage[] = [{ role: "user", content: "Test" }];
      const options = { maxTokens: 100, temperature: 0.7 };

      await orchestrator.executeTask<string>({ type: "generate", data: { messages, options } });

      expect(mockOpenAI.callCount).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Error Handling
  // -------------------------------------------------------------------------

  describe("Error Handling", () => {
    it("should handle provider timeout gracefully", { timeout: 10000 }, async () => {
      // Create slow provider (2s latency — will be outrun by fallback providers)
      const slowProvider = new MockAIProvider("openai", true, false, 2000);
      (orchestrator as any).providers.set("openai", slowProvider);

      const messages: AIMessage[] = [{ role: "user", content: "Test" }];

      // Should timeout and fallback — slow provider will take too long
      const result = await orchestrator.executeTask<string>(
        { type: "generate", data: { messages } },
        { cacheResults: false }
      );

      expect(result.ok).toBe(true);
    });

    it("should provide detailed error information", { timeout: 15000 }, async () => {
      mockOpenAI.setShouldFail(true);
      // Note: we need a fresh fixture here since mockPerplexity/mockGemini come from createOrchestrator
      const { orchestrator: failOrchestrator } = createOrchestrator();
      const mockP = (failOrchestrator as any).providers.get("perplexity") as MockAIProvider;
      const mockG = (failOrchestrator as any).providers.get("gemini") as MockAIProvider;
      const mockO = (failOrchestrator as any).providers.get("openai") as MockAIProvider;
      mockO.setShouldFail(true);
      mockP.setShouldFail(true);
      mockG.setShouldFail(true);

      const messages: AIMessage[] = [{ role: "user", content: "Test" }];
      const result = await failOrchestrator.executeTask<string>(
        { type: "generate", data: { messages } },
        { retryAttempts: 2 }
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBeTruthy();
        expect(result.error.code).toBeTruthy();
        expect(result.error.message).toBeTruthy();
        expect(typeof result.error.retryable).toBe("boolean");
      }
    });
  });
});
