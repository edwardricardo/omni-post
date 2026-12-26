/**
 * Application Layer - Analytics Use Cases Unit Tests
 *
 * Tests for GetCrossPlatformAnalytics and CalculateROI use cases.
 *
 * @file AnalyticsUseCases.test.ts
 * @description Tests for Analytics Use Cases (TDD)
 * @layer infrastructure
 */

import { describe, it, beforeEach, vi, expect } from "vitest";
import { randomUUID } from "crypto";

import {
  GetCrossPlatformAnalyticsUseCase,
  CalculateROIUseCase,
  type GetAnalyticsInput,
  type CalculateROIInput,
} from "@core/analytics/index.js";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";

function createMocks() {
  const mockCrossPlatformEngine = {
    generateCrossPlatformMetrics: vi.fn(async () => ({
      summary: {
        totalPosts: 150,
        totalEngagements: 25000,
        avgEngagementRate: 3.5,
        totalReach: 500000,
        topPerformingProvider: "INSTAGRAM",
      },
      byProvider: {},
      contentInsights: {},
      audienceAnalytics: {},
      benchmarking: {},
      trends: {},
      recommendations: [],
    })),
  };

  const mockROICalculator = {
    calculateROI: vi.fn(async () => ({
      totalInvestment: 5000,
      totalRevenue: 15000,
      roi: 200,
      roiPercentage: 200,
      breakdown: {},
    })),
    calculateChannelROI: vi.fn(async () => ({
      channels: [],
      bestPerforming: "INSTAGRAM",
      recommendations: [],
    })),
  };

  return {
    mockCrossPlatformEngine,
    mockROICalculator,
  };
}

describe("Analytics Use Cases (TDD)", () => {
  // Mock dependencies
  let mockCrossPlatformEngine: ReturnType<typeof createMocks>["mockCrossPlatformEngine"];
  let mockROICalculator: ReturnType<typeof createMocks>["mockROICalculator"];

  beforeEach(() => {
    const mocks = createMocks();
    mockCrossPlatformEngine = mocks.mockCrossPlatformEngine;
    mockROICalculator = mocks.mockROICalculator;
  });

  describe("GetCrossPlatformAnalyticsUseCase", () => {
    it("should get cross-platform analytics for an account", async () => {
      const useCase = new GetCrossPlatformAnalyticsUseCase(mockCrossPlatformEngine);

      const input: GetAnalyticsInput = {
        accountId: randomUUID(),
        timeRange: "30d",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.summary).toBeTruthy();
        expect(result.value.summary.totalPosts >= 0).toBeTruthy();
        expect(result.value.summary.avgEngagementRate >= 0).toBeTruthy();
      }
    });

    it("should filter analytics by project", async () => {
      const useCase = new GetCrossPlatformAnalyticsUseCase(mockCrossPlatformEngine);

      const input: GetAnalyticsInput = {
        accountId: randomUUID(),
        projectId: randomUUID(),
        timeRange: "7d",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
    });

    it("should support custom date range", async () => {
      const useCase = new GetCrossPlatformAnalyticsUseCase(mockCrossPlatformEngine);

      const input: GetAnalyticsInput = {
        accountId: randomUUID(),
        timeRange: "custom",
        startDate: new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString(),
        endDate: new Date().toISOString(),
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
    });

    it("should reject empty account ID", async () => {
      const useCase = new GetCrossPlatformAnalyticsUseCase(mockCrossPlatformEngine);

      const input: GetAnalyticsInput = {
        accountId: "",
        timeRange: "30d",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(result.error.code).toBe(USE_CASE_ERRORS.VALIDATION_FAILED);
      }
    });
  });

  describe("CalculateROIUseCase", () => {
    it("should calculate ROI by channel", async () => {
      const useCase = new CalculateROIUseCase(mockROICalculator);

      const input: CalculateROIInput = {
        accountId: randomUUID(),
        timeRange: "30d",
        byChannel: true,
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(
          result.value.channelBreakdown !== undefined || result.value.breakdown !== undefined
        ).toBeTruthy();
      }
    });

    it("should reject empty account ID", async () => {
      const useCase = new CalculateROIUseCase(mockROICalculator);

      const input: CalculateROIInput = {
        accountId: "",
        timeRange: "30d",
      };

      const result = await useCase.execute(input);

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(result.error.code).toBe(USE_CASE_ERRORS.VALIDATION_FAILED);
      }
    });
  });
});
