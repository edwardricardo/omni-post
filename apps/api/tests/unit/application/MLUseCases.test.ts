/**
 * @file MLUseCases.test.ts
 * @description Application Layer - ML Use Cases Unit Tests.
 *              Tests AI-powered optimization with heuristic fallback.
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect } from "vitest";

import { OptimizeContentUseCase, type OptimizeContentInput } from "@core/ml/index.js";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";

/**
 * Mock AIService that simulates AI unavailability (for heuristic fallback tests)
 */
function createFailingAIServiceMock() {
  return {
    optimizeContent: async () => {
      throw new Error("AI unavailable");
    },
    generateVariations: async () => {
      throw new Error("AI unavailable");
    },
    analyzeContent: async () => {
      throw new Error("AI unavailable");
    },
    generateContent: async () => {
      throw new Error("AI unavailable");
    },
    predictPerformance: async () => {
      throw new Error("AI unavailable");
    },
    smartAnalysis: async () => {
      throw new Error("AI unavailable");
    },
  } as any;
}

/**
 * Mock AIService that returns successful AI optimization results
 */
function createSuccessfulAIServiceMock() {
  return {
    optimizeContent: async () => ({
      success: true,
      optimization: {
        optimizedText: "AI-optimized content here",
        changes: [
          {
            type: "modified" as const,
            original: "original",
            optimized: "optimized",
            reason: "Improved engagement hooks",
          },
        ],
        hashtags: ["#trending", "#social"],
        mentions: [],
        mediasuggestions: [],
        platformSpecific: {},
      },
      metadata: { provider: "openai", model: "gpt-4", tokensUsed: 150, latency: 500 },
    }),
    generateVariations: async (_content: string, _type: string, count: number) => ({
      success: true,
      variations: Array.from({ length: count }, (_, i) => `Variation ${i + 1}`),
      metadata: { provider: "openai" },
    }),
    analyzeContent: async () => ({
      success: true,
      analysis: {
        tone: {
          detected: "enthusiastic",
          confidence: 0.85,
          suggestions: ["conversational", "professional"],
        },
      },
      metadata: { provider: "openai" },
    }),
    generateContent: async () => {
      throw new Error("Not needed");
    },
    predictPerformance: async () => {
      throw new Error("Not needed");
    },
    smartAnalysis: async () => {
      throw new Error("Not needed");
    },
  } as any;
}

describe("ML Use Cases (Tier 0)", () => {
  describe("OptimizeContentUseCase — Heuristic Fallback", () => {
    let useCase: OptimizeContentUseCase;

    beforeEach(() => {
      useCase = new OptimizeContentUseCase(createFailingAIServiceMock());
    });

    it("returns recommendations when AI is unavailable (heuristic fallback)", async () => {
      const input: OptimizeContentInput = {
        content: "Check out our new product launch! #product",
        provider: "X",
        optimizationGoal: "engagement",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.optimizedContent.length > 0).toBeTruthy();
      expect(Array.isArray(result.value.recommendations)).toBeTruthy();
      expect(result.value.recommendations.length > 0).toBeTruthy();
      expect(typeof result.value.predictedImprovement).toBe("number");
      expect(result.value.optimizationGoal).toBe("engagement");
      expect(result.value.originalContent).toBe(input.content);
    });

    it("optimizes content for reach on Facebook via heuristic fallback", async () => {
      const input: OptimizeContentInput = {
        content: "Important announcement for our community",
        provider: "FACEBOOK",
        optimizationGoal: "reach",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.optimizationGoal).toBe("reach");
    });

    it("generates requested number of heuristic variations", async () => {
      const input: OptimizeContentInput = {
        content: "Join us for an exciting event!",
        provider: "INSTAGRAM",
        optimizationGoal: "engagement",
        generateVariations: true,
        variationCount: 3,
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.variations).toBeTruthy();
      expect(result.value.variations?.length).toBe(3);
      for (const variation of result.value.variations ?? []) {
        expect(variation.content.length > 0).toBeTruthy();
        expect(Array.isArray(variation.changes)).toBeTruthy();
        expect(typeof variation.expectedImprovement).toBe("number");
      }
    });

    it("rejects empty content with VALIDATION_FAILED", async () => {
      const input: OptimizeContentInput = {
        content: "",
        provider: "X",
        optimizationGoal: "engagement",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeFalsy();
      expect(result.error.code).toBe(USE_CASE_ERRORS.VALIDATION_FAILED);
    });

    it("truncates content exceeding X platform limit of 280 chars", async () => {
      const longContent = "A".repeat(500);
      const input: OptimizeContentInput = {
        content: longContent,
        provider: "X",
        optimizationGoal: "engagement",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.optimizedContent.length <= 280).toBeTruthy();
      expect(
        result.value.recommendations.some((r) => r.includes("truncat") || r.includes("limit"))
      ).toBeTruthy();
    });

    it("includes heuristic tone analysis when requested", async () => {
      const input: OptimizeContentInput = {
        content: "Amazing product launch!",
        provider: "INSTAGRAM",
        optimizationGoal: "engagement",
        includeToneAnalysis: true,
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.toneAnalysis).toBeTruthy();
      expect(result.value.toneAnalysis?.currentTone).toBeTruthy();
      expect(Array.isArray(result.value.toneAnalysis?.suggestedTones)).toBeTruthy();
    });
  });

  describe("OptimizeContentUseCase — AI-powered", () => {
    let useCase: OptimizeContentUseCase;

    beforeEach(() => {
      useCase = new OptimizeContentUseCase(createSuccessfulAIServiceMock());
    });

    it("returns AI-generated optimization when AI is available", async () => {
      const input: OptimizeContentInput = {
        content: "Check out our new product launch!",
        provider: "X",
        optimizationGoal: "engagement",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.optimizedContent).toBe("AI-optimized content here");
      expect(result.value.recommendations.some((r) => r.includes("engagement hooks"))).toBeTruthy();
      expect(result.value.recommendations.some((r) => r.includes("#trending"))).toBeTruthy();
    });

    it("returns AI-generated variations when requested", async () => {
      const input: OptimizeContentInput = {
        content: "Join us for an exciting event!",
        provider: "INSTAGRAM",
        optimizationGoal: "engagement",
        generateVariations: true,
        variationCount: 2,
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.variations).toBeTruthy();
      expect(result.value.variations?.length).toBe(2);
      expect(result.value.variations?.[0]?.content).toBe("Variation 1");
    });

    it("returns AI tone analysis when requested", async () => {
      const input: OptimizeContentInput = {
        content: "Amazing product launch!",
        provider: "INSTAGRAM",
        optimizationGoal: "engagement",
        includeToneAnalysis: true,
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      expect(result.value.toneAnalysis).toBeTruthy();
      expect(result.value.toneAnalysis?.currentTone).toBe("enthusiastic");
      expect(result.value.toneAnalysis?.suggestedTones).toEqual(["conversational", "professional"]);
    });
  });
});
