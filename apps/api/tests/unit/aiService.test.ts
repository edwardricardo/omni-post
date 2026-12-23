/**
 * @file aiService.test.ts
 * @description Unit tests for AIService. Mocks AIOrchestrator.createFromEnv() via
 *   vi.mock() so the admin orchestrator path can be stubbed without real AI calls.
 *   Mocks AiRequestService so BYOK/pool routing can be verified independently.
 * @layer infrastructure
 */

import { describe, it, vi, expect, beforeEach } from "vitest";

// ============================================================================
// Shared mock orchestrator instance — replaced per-test via stubOrchestrator()
// ============================================================================

const mockOrchestrator = {
  generateContent: vi.fn(),
  generateImage: vi.fn(),
};

// Intercept AIOrchestrator.createFromEnv() so AIService.getAdminOrchestrator()
// returns our shared mock. The mock class is a minimal stand-in — only the static
// factory is exercised in these tests.
vi.mock("../../src/ai/orchestrator.js", () => ({
  AIOrchestrator: class {
    static createFromEnv() {
      return mockOrchestrator;
    }
  },
}));

import { AIService } from "../../src/ai/aiService.js";
import type { AiRequestService } from "@core/ai/AiRequestService.js";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";
import { InMemoryCacheAdapter } from "@adapters/cache-redis";

// ============================================================================
// Minimal fixtures — shape mirrors what aiOrchestrator actually returns
// ============================================================================

const METADATA = {
  provider: "openai" as const,
  model: "gpt-4",
  tokensUsed: 150,
  latency: 250,
  cached: false,
};

// ============================================================================
// Helpers
// ============================================================================

/** Builds a minimal AiRequestService stub. Tests without accountId never hit it. */
function createMockAiRequestService(): AiRequestService {
  return {
    executeRequest: vi.fn(),
  } as unknown as AiRequestService;
}

/**
 * Constructs an AIService with all 3 dependencies (request service, scheduler,
 * cache). The orchestrator is intercepted via `vi.mock` above so scheduler/cache
 * are never exercised — but the constructor signature requires them.
 */
function buildAIService(): AIService {
  return new AIService(
    createMockAiRequestService(),
    new NoopBackgroundTaskScheduler(),
    new InMemoryCacheAdapter()
  );
}

/** Sets a mocked implementation on the shared orchestrator stub. */
function stubOrchestrator<K extends keyof typeof mockOrchestrator>(
  method: K,
  impl: (...args: any[]) => any
) {
  mockOrchestrator[method].mockImplementation(impl);
}

beforeEach(() => {
  // Reset every orchestrator method between tests to avoid cross-test leakage.
  for (const fn of Object.values(mockOrchestrator)) {
    fn.mockReset();
  }
});

// ============================================================================
// Content Generation
// ============================================================================

describe("AIService - Content Generation", () => {
  it("should generate content with default options", async () => {
    const aiService = buildAIService();
    stubOrchestrator("generateContent", async () => ({
      ok: true,
      value: "AI is transforming content creation.",
      metadata: METADATA,
    }));

    const result = await aiService.generateContent([
      { role: "user", content: "Write a tweet about AI" },
    ]);

    expect(result.success).toBeTruthy();
    expect(result.content).toBeTruthy();
    expect(result.metadata).toBeTruthy();
    expect(result.metadata.provider).toBe("openai");
    expect(result.metadata.tokensUsed > 0).toBeTruthy();
  });

  it("should throw when orchestrator returns rate-limit error", async () => {
    const aiService = buildAIService();
    stubOrchestrator("generateContent", async () => ({
      ok: false,
      error: { message: "API rate limit exceeded", code: "RATE_LIMIT" },
      metadata: METADATA,
    }));

    await expect(
      aiService.generateContent([{ role: "user", content: "Write something" }])
    ).rejects.toThrow(/rate limit|failed/);
  });

  it("should handle string error from orchestrator", async () => {
    const aiService = buildAIService();
    stubOrchestrator("generateContent", async () => ({
      ok: false,
      error: "Simple error message",
      metadata: METADATA,
    }));

    await expect(
      aiService.generateContent([{ role: "user", content: "Write something" }])
    ).rejects.toThrow("Simple error message");
  });
});
