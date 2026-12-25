/**
 * @file aiService.test.ts
 * @description Unit tests for AIService. Mocks AIOrchestrator.createFromEnv() via
 *   vi.mock() so the admin orchestrator path can be stubbed without real AI calls.
 *   Mocks AiRequestService so BYOK/pool routing can be verified independently.
 * @layer infrastructure
 */

import { describe, it, vi, expect, beforeEach } from "vitest";

// ============================================================================
// Shared mock orchestrator instance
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
// Helpers
// ============================================================================

/** Builds a minimal AiRequestService stub. */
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
function buildAIService(requests = createMockAiRequestService()): AIService {
  return new AIService(requests, new NoopBackgroundTaskScheduler(), new InMemoryCacheAdapter());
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
  const MESSAGES = [{ role: "user" as const, content: "Write a tweet about AI" }];

  it("generates with the credentials of the Organization, and never with the environment's", async () => {
    const requests = createMockAiRequestService();
    vi.mocked(requests.executeRequest).mockResolvedValueOnce({
      ok: true,
      value: {
        response: "AI is transforming content creation.",
        provider: "openai",
        model: "gpt-4",
        tokensUsed: 150,
        isByok: true,
      },
    } as Awaited<ReturnType<AiRequestService["executeRequest"]>>);

    const result = await buildAIService(requests).generateContent(MESSAGES, undefined, "account-1");

    expect(result).toEqual({
      success: true,
      content: "AI is transforming content creation.",
      metadata: { provider: "openai", model: "gpt-4", tokensUsed: 150, isByok: true },
    });
    expect(requests.executeRequest).toHaveBeenCalledExactlyOnceWith({
      accountId: "account-1",
      task: { type: "generate", data: { messages: MESSAGES } },
    });
    expect(mockOrchestrator.generateContent).not.toHaveBeenCalled();
  });

  it.each(["RATE_LIMIT_EXCEEDED", "NO_PROVIDERS_CONFIGURED"] as const)(
    "raises %s and does not fall back to the environment's keys",
    async (error) => {
      const requests = createMockAiRequestService();
      vi.mocked(requests.executeRequest).mockResolvedValueOnce({ ok: false, error });

      await expect(
        buildAIService(requests).generateContent(MESSAGES, undefined, "account-1")
      ).rejects.toThrow(error);

      expect(mockOrchestrator.generateContent).not.toHaveBeenCalled();
    }
  );
});
