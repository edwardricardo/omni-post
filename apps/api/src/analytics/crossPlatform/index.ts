/**
 * @file index.ts
 * @description Main orchestrator that coordinates all analytics modules to generate
 *              comprehensive cross-platform metrics.
 * @layer infrastructure
 */

import type { CachePort } from "@ports/core";
import { createLogger } from "../../lib/logger.js";

const analyticsLogger = createLogger("analytics");

import type { CrossPlatformMetrics, TimeRange } from "@shared/types/analytics.js";
import type { ProjectQueryRepositoryPort } from "@core/domain/repositories/ProjectQueryRepository.js";
import type { AnalyticsReadRepositoryPort } from "@core/domain/repositories/AnalyticsReadRepository.js";

import type { CrossPlatformAnalyticsOptions } from "./types.js";
import {
  getAnalyticsData,
  getPostsData,
  getChannelsData,
  getCompetitorData,
} from "./dataFetcher.js";
import { generateSummary, generateProviderMetrics } from "./summaryGenerator.js";
import { generateContentInsights } from "./contentAnalyzer.js";
// Future: audienceAnalyzer — deleted (100% fake demographics data)
import { generateTrendAnalysis } from "./trendAnalyzer.js";
import { generateCompetitiveAnalysis, generateBasicBenchmarking } from "./competitiveAnalyzer.js";
import { generateRecommendations } from "./recommendationEngine.js";

// Re-export types and options for external use
export type { CrossPlatformAnalyticsOptions } from "./types.js";
export type { CrossPlatformMetrics } from "@shared/types/analytics.js";

/**
 * Cross-Platform Analytics Engine
 *
 * Generates comprehensive analytics across all social media platforms.
 * Uses caching to optimize performance for repeated queries.
 */
export class CrossPlatformAnalyticsEngine {
  private cachePrefix = "analytics:cross_platform:";
  private cacheTTL = 300; // 5 minutes

  constructor(
    private readonly cache: CachePort,
    private readonly projectRepository: ProjectQueryRepositoryPort,
    private readonly analyticsRepository: AnalyticsReadRepositoryPort
  ) {}

  /**
   * @method generateCrossPlatformMetrics
   * @description Returns the cross-platform metrics for the options, read through the cache under a key built
   *              from the account, project, time range and providers; on a miss it computes them (summary,
   *              per-provider metrics, content insights, trends, benchmarking and recommendations) and caches
   *              them for 300 seconds under the `analytics:cross-platform` tag.
   * @param options - Account, optional project and providers, time range and whether competitive data is included
   * @returns The cross-platform metrics
   * @throws The error of a failed computation, after it is logged
   */
  async generateCrossPlatformMetrics(
    options: CrossPlatformAnalyticsOptions
  ): Promise<CrossPlatformMetrics> {
    const cacheKey = this.generateCacheKey(options);
    return this.cache.getOrSet(cacheKey, () => this.computeCrossPlatformMetrics(options), {
      ttlSeconds: this.cacheTTL,
      tags: ["analytics:cross-platform"],
    });
  }

  private async computeCrossPlatformMetrics(
    options: CrossPlatformAnalyticsOptions
  ): Promise<CrossPlatformMetrics> {
    try {
      // Get date range
      const { startDate, endDate } = this.calculateDateRange(
        options.timeRange,
        options.startDate,
        options.endDate
      );

      // Get all relevant data in parallel
      const [analyticsData, postsData, channelsData, competitorData] = await Promise.all([
        getAnalyticsData(
          options,
          startDate,
          endDate,
          this.analyticsRepository,
          this.projectRepository
        ),
        getPostsData(options, startDate, endDate, this.projectRepository),
        getChannelsData(options, this.projectRepository),
        options.includeCompetitive ? getCompetitorData(options) : null,
      ]);

      // Process core metrics in parallel where possible
      const [summary, byProvider, contentInsights, trends] = await Promise.all([
        generateSummary(analyticsData, postsData),
        generateProviderMetrics(analyticsData, postsData, channelsData),
        generateContentInsights(analyticsData, postsData),
        generateTrendAnalysis(analyticsData, startDate, endDate),
      ]);

      // Future: audienceAnalytics — requires real provider API demographic data
      const audienceAnalytics = undefined;

      // Generate competitive analysis if requested
      const benchmarking =
        options.includeCompetitive && competitorData
          ? await generateCompetitiveAnalysis(analyticsData, competitorData)
          : await generateBasicBenchmarking(analyticsData);

      // Generate rule-based recommendations
      const recommendations = await generateRecommendations({
        summary,
        byProvider,
        contentInsights,
        trends,
      });

      const result: CrossPlatformMetrics = {
        summary,
        byProvider,
        contentInsights,
        ...(audienceAnalytics !== undefined && { audienceAnalytics }),
        benchmarking,
        trends,
        recommendations,
      };

      return result;
    } catch (error) {
      analyticsLogger.error({ err: error }, "Error generating cross-platform metrics");
      throw error;
    }
  }

  /**
   * @method generateCacheKey
   * @description Builds the cache key from the account id, the project id (or "all"), the time range and the
   *              providers joined by commas (or "all"). Dates of a custom range and the competitive flag are not part of the key.
   * @param options - Analytics options
   * @returns The cache key
   */
  public generateCacheKey(options: CrossPlatformAnalyticsOptions): string {
    const key = `${this.cachePrefix}${options.accountId}_${options.projectId || "all"}_${options.timeRange}_${options.providers?.join(",") || "all"}`;
    return key;
  }

  /**
   * @method findTopPerformingProvider
   * @description Finds the provider with the highest engagement rate, computed as likes, comments and shares
   *              over views, in percent. A provider with no views has a rate of 0. Exposed as a public method for testability.
   * @param providerPerformance - Analytics records grouped by provider name
   * @returns Name of the provider with the highest engagement rate; "twitter" when no provider has a rate above 0
   */
  public findTopPerformingProvider(
    providerPerformance: Record<
      string,
      Array<{
        views?: number | null;
        likes?: number | null;
        comments?: number | null;
        shares?: number | null;
      }>
    >
  ): string {
    let topProvider = "";
    let bestEngagementRate = 0;

    for (const [provider, analytics] of Object.entries(providerPerformance)) {
      const totalImpressions = analytics.reduce((sum, a) => sum + (a.views ?? 0), 0);
      const totalEngagements = analytics.reduce(
        (sum, a) => sum + (a.likes ?? 0) + (a.comments ?? 0) + (a.shares ?? 0),
        0
      );
      const engagementRate = totalImpressions > 0 ? (totalEngagements / totalImpressions) * 100 : 0;

      if (engagementRate > bestEngagementRate) {
        bestEngagementRate = engagementRate;
        topProvider = provider;
      }
    }

    return topProvider || "twitter";
  }

  /**
   * @method calculateDateRange
   * @description Resolves the period to query. The end is the given end date or now; the start is 7, 30, 90 or 365
   *              days before the end for "7d", "30d", "90d" and "1y". For "custom" it is the given start date, or 30 days
   *              before the end without one. Any other time range uses 30 days.
   * @param timeRange - Requested time range
   * @param startDate - Start used by the "custom" range
   * @param endDate - End of the period; defaults to now
   * @returns The start and end dates of the period
   */
  public calculateDateRange(
    timeRange: TimeRange,
    startDate?: Date,
    endDate?: Date
  ): { startDate: Date; endDate: Date } {
    const now = new Date();
    const end = endDate || now;

    let start: Date;
    switch (timeRange) {
      case "7d":
        start = new Date(end.getTime() - 7 * 24 * 60 * 60 * 1000);
        break;
      case "30d":
        start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      case "90d":
        start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
        break;
      case "1y":
        start = new Date(end.getTime() - 365 * 24 * 60 * 60 * 1000);
        break;
      case "custom":
        start = startDate || new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
        break;
      default:
        start = new Date(end.getTime() - 30 * 24 * 60 * 60 * 1000);
    }

    return { startDate: start, endDate: end };
  }
}
