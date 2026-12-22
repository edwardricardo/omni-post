/**
 * @file index.ts
 * @description Barrel export for the API layer, re-exporting the API client singleton, the
 *              providers query hook and the API types.
 * @layer infrastructure
 */

// API Client exports
export { apiClient } from "./client";

// Types
export type {
  Project,
  Post,
  PostMedia,
  Provider,
  ProviderCapability,
  CreatePostRequest,
  UpdatePostRequest,
  PaginatedResponse,
  ApiResponse,
  ValidationError,
  ErrorResponse,
} from "./types";

// React Hooks
export { useApiProviders } from "./hooks";
