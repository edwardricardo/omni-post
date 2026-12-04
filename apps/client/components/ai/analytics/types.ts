/**
 * @file types.ts
 * @description TypeScript interfaces and union types used across the predictive
 * analytics components, including ROIForecast, AudienceInsight, CompetitorAnalysis,
 * AnalysisTab, Timeframe, and PredictiveAnalyticsProps.
 * @layer infrastructure
 */

export interface ROIForecast {
  timeframe: "7d" | "30d" | "90d";
  expectedROI: number;
  confidence: number;
  breakdown: {
    organicReach: number;
    paidReach: number;
    conversions: number;
    revenue: number;
    cost: number;
  };
  factors: Array<{
    name: string;
    impact: number;
    description: string;
  }>;
}

export interface AudienceInsight {
  segment: string;
  size: number;
  engagement: number;
  growthRate: number;
  demographics: {
    ageGroup: string;
    location: string;
    interests: string[];
  };
  behavior: {
    activeHours: string;
    preferredContent: string[];
    engagementTriggers: string[];
  };
  predictions: {
    nextWeekActivity: number;
    seasonalTrends: string;
    contentPreferences: string[];
  };
}

export interface CompetitorAnalysis {
  competitor: string;
  performance: {
    avgEngagement: number;
    postFrequency: number;
    topContentTypes: string[];
  };
  opportunities: string[];
  threats: string[];
  benchmarkComparison: {
    engagement: "above" | "below" | "similar";
    reach: "above" | "below" | "similar";
    growth: "above" | "below" | "similar";
  };
}

export interface PredictiveAnalyticsProps {
  accountId: string;
  contentId?: string;
  platforms?: string[];
  timeframe?: "7d" | "30d" | "90d";
  analysisType?: "roi" | "audience" | "competitive";
  showAdvanced?: boolean;
}

export type AnalysisTab = "roi" | "audience" | "competitive";
export type Timeframe = "7d" | "30d" | "90d";
