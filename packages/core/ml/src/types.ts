/**
 * @file types.ts
 * @description Type definitions for ML use cases including MLProvider, OptimizationGoal, and input/output DTOs for content optimization.
 * @layer application
 */

/**
 * Supported social media providers
 */
export type MLProvider = "X" | "FACEBOOK" | "INSTAGRAM" | "TIKTOK" | "YOUTUBE" | "LINKEDIN";

/**
 * Optimization goals
 */
export type OptimizationGoal = "engagement" | "reach" | "clicks" | "conversions";

// ============ OptimizeContent Types ============

export interface OptimizeContentInput {
  content: string;
  provider: MLProvider;
  optimizationGoal: OptimizationGoal;
  generateVariations?: boolean;
  variationCount?: number;
  includeToneAnalysis?: boolean;
}

export interface ContentVariation {
  content: string;
  changes: string[];
  expectedImprovement: number;
}

export interface OptimizeContentOutput {
  originalContent: string;
  optimizedContent: string;
  optimizationGoal: OptimizationGoal;
  recommendations: string[];
  predictedImprovement: number;
  variations?: ContentVariation[];
  toneAnalysis?: {
    currentTone: string;
    suggestedTones: string[];
  };
}
