/**
 * @file providerTypes.ts
 * @description Shared type definitions used across provider adapter packages —
 *   provider metadata, its authentication type, and provider constraints.
 * @layer infrastructure
 */

import type { ProviderId } from "@ports/core";

export type ProviderAuthType = "oauth" | "api_key" | "username_password";

export interface ProviderMetadata {
  id: ProviderId;
  name: string;
  displayName: string;
  description: string;
  icon: string;
  color: string;
  website: string;
  authType: ProviderAuthType;
  requiredScopes?: string[];
  status: "active" | "beta" | "coming_soon" | "maintenance" | "deprecated";
}

export interface ProviderConstraints {
  requiresApproval?: boolean;
  restrictedContent?: string[];
  geographicRestrictions?: string[];
  businessAccountRequired?: boolean;
  verificationRequired?: boolean;
}
