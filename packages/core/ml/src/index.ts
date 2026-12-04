/**
 * @file index.ts
 * @description Barrel export for the ML content-optimization use case and its shared type definitions.
 * @layer application
 */

// Types
export type {
  MLProvider,
  OptimizationGoal,
  // OptimizeContent types
  OptimizeContentInput,
  OptimizeContentOutput,
  ContentVariation,
} from "./types.js";

// Use Cases
export { OptimizeContentUseCase } from "./OptimizeContentUseCase.js";
