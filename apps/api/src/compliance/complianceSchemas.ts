/**
 * @file complianceSchemas.ts
 * @description Zod validation schemas for compliance endpoints.
 * @layer infrastructure
 */

import { z } from "zod";

export const updateGdprSettingsSchema = z.object({
  privacyPolicyUrl: z.string().url().nullable().optional(),
  cookiePolicyUrl: z.string().url().nullable().optional(),
  termsOfServiceUrl: z.string().url().nullable().optional(),
  dpoType: z.enum(["INTERNAL", "EXTERNAL"]).optional(),
  dpoEmail: z.string().email().nullable().optional(),
  dpoUrl: z.string().url().nullable().optional(),
  dataRetentionDays: z.number().int().min(30).max(3650).optional(),
  auditLogRetentionDays: z.number().int().min(30).max(3650).optional(),
  enableAutoDataDeletion: z.boolean().optional(),
  dsarResponseDays: z.number().int().min(15).max(45).optional(),
  defaultJurisdiction: z.enum(["GDPR", "LGPD", "CCPA", "PIPEDA", "OTHER"]).optional(),
  enableRightToErasure: z.boolean().optional(),
  enableDataExport: z.boolean().optional(),
  enableDataAccess: z.boolean().optional(),
  enableBreachNotification: z.boolean().optional(),
});

/**
 * How long the IP allowlist may be. The whole list is read on each administrator's request, so it
 * is held to a size one read stays small at: 500 entries, far past the offices and gateways a
 * platform has, each of at most 64 characters, past the 49 of the longest one there is, an IPv6
 * range that ends in a dotted IPv4 address. What an entry may say is the use case's to decide.
 */
const IP_ALLOWLIST_MAX_ENTRIES = 500;
const IP_ALLOWLIST_ENTRY_MAX_LENGTH = 64;

export const updateSecuritySettingsSchema = z.object({
  require2FA: z.boolean().exactOptional(),
  sessionTimeoutMinutes: z.number().int().min(15).max(10080).exactOptional(),
  maxLoginAttempts: z.number().int().min(3).max(20).exactOptional(),
  passwordMinLength: z.number().int().min(6).max(128).exactOptional(),
  requireUppercase: z.boolean().exactOptional(),
  requireSpecialChar: z.boolean().exactOptional(),
  ipAllowlistEnabled: z.boolean().exactOptional(),
  ipAllowlist: z
    .array(z.string().max(IP_ALLOWLIST_ENTRY_MAX_LENGTH))
    .max(IP_ALLOWLIST_MAX_ENTRIES)
    .exactOptional(),
});

export const dsarFiltersSchema = z.object({
  status: z.enum(["PENDING", "IN_PROGRESS", "COMPLETED", "REJECTED", "EXPIRED"]).optional(),
  type: z.enum(["EXPORT", "DELETION", "ACCESS"]).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const submitDsarSchema = z.object({
  email: z.string().email(),
  name: z.string().optional(),
  type: z.enum(["EXPORT", "DELETION", "ACCESS"]),
  jurisdiction: z.enum(["GDPR", "LGPD", "CCPA", "PIPEDA", "OTHER"]).optional(),
});

export const createBreachSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  discoveredAt: z.string(),
  severity: z.enum(["LOW", "MEDIUM", "HIGH", "CRITICAL"]),
  dataTypesAffected: z.array(z.string()).min(1),
  affectedUserCount: z.number().int().min(0).optional(),
});

export const breachFiltersSchema = z.object({
  resolved: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const rejectDsarSchema = z.object({
  reason: z.string().min(1),
});

export const completeDsarSchema = z.object({
  exportUrl: z.string().url().optional(),
});
