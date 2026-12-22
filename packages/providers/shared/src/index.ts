/**
 * @file index.ts
 * @description Barrel exports for the shared provider package: composition
 *   helpers, structured errors, and the shared metadata and constraint types
 *   used by concrete provider adapters.
 * @layer infrastructure
 */

// Composition helpers (stateless functions used by concrete adapters)
export { validateCredentialStructure, mapErrorToPublishError } from "./helpers.js";

// Structured provider errors
export { ProviderError, ProviderErrorCode } from "./ProviderError.js";

// Shared metadata and constraint types
export type { ProviderMetadata, ProviderConstraints, ProviderAuthType } from "./providerTypes.js";
