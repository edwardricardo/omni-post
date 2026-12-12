/**
 * @file index.ts
 * @description Barrel export for the API layer, re-exporting the API client singleton, the
 *              providers query hook, the API types and the React context provider.
 * @layer infrastructure
 */

// API Client exports
export { apiClient } from "./client";

// Types
export type {
  Project,
  Post,
  PostMedia,
  PostThread,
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

// Context
export { ApiProvider } from "./context";
