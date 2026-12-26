/**
 * @file index.ts
 * @description Barrel export for analytics use cases, ports, and shared type definitions.
 * @layer application
 */

// Types
export type {
  TimeRange,
  ProviderType,
  // GetAnalytics types
  GetAnalyticsInput,
  GetAnalyticsOutput,
  AnalyticsSummary,
  // CalculateROI types
  CalculateROIInput,
  CalculateROIOutput,
  InvestmentDetails,
  ChannelROI,
} from "./types.js";

// Use Cases
export {
  GetCrossPlatformAnalyticsUseCase,
  type CrossPlatformAnalyticsPort,
} from "./GetCrossPlatformAnalyticsUseCase.js";

export { CalculateROIUseCase, type ROICalculatorPort } from "./CalculateROIUseCase.js";
