/**
 * @file providerTypes.ts
 * @description Shared type definitions used across provider adapter packages —
 *   metadata, constraints, connection configuration, credentials, capabilities,
 *   and account/health-check return types.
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

export interface ConnectionConfig {
  accessToken?: string;
  refreshToken?: string;
  apiKey?: string;
  apiSecret?: string;
  accountId?: string;
  accountName?: string;
  profileImage?: string;
  connectedAt: Date;
  expiresAt?: Date;
}

export interface ProviderCredentials {
  [key: string]: string | undefined;
}

export interface ProviderCapabilities {
  publish: boolean;
  schedule: boolean;
  analytics: boolean;
  comments: boolean;
  replies: boolean;
  threading: boolean;
}

export interface HealthCheckResult {
  healthy: boolean;
  latency?: number;
  quotaRemaining?: number;
  nextReset?: Date;
  warnings?: string[];
}

export interface AccountInfo {
  id: string;
  name: string;
  username?: string;
  profileImage?: string;
  verified?: boolean;
  followers?: number;
}
