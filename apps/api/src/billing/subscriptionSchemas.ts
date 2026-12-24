/**
 * @file subscriptionSchemas.ts
 * @description Zod validation schemas for subscription-related requests.
 *   Covers the provider-based model and the read of a plan by its tier.
 * @layer infrastructure
 */

import { z } from "zod";
import { IdSchema } from "@packages/api-common";
import { SecureSchemas } from "../security/inputValidation.js";

// ═══════════════════════════════════════════════════════════════
// Provider-based schemas
// ═══════════════════════════════════════════════════════════════

const StatusSchema = z.enum(["TRIALING", "ACTIVE", "PAST_DUE", "CANCELED", "GRANDFATHERED"]);
const BillingCycleSchema = z.enum(["monthly", "yearly"]);

export const ParamsWithAccountIdSchema = z.object({
  accountId: IdSchema,
});

/** Start trial for an account */
export const StartTrialSchema = z.object({
  bundleId: z.string().optional(),
  providers: z.array(z.string()).optional(),
  trialDays: z.number().int().min(1).max(90).default(14),
});

/** Filter subscriptions by status/type */
export const SubscriptionFiltersSchema = z.object({
  status: StatusSchema.optional(),
  planType: z.enum(["bundle", "custom"]).optional(),
  search: z.string().optional(),
  sortBy: z.enum(["createdAt", "updatedAt", "pricePerMonth", "status"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50),
});

export const ExportQuerySchema = z.object({
  format: z.enum(["json", "csv"]).default("json"),
  status: StatusSchema.optional(),
  startDate: z.string().pipe(z.coerce.date()).optional(),
  endDate: z.string().pipe(z.coerce.date()).optional(),
});

// ═══════════════════════════════════════════════════════════════
// Tier-based schemas
// ═══════════════════════════════════════════════════════════════

/** The path of the read of one plan, named by its tier. */
export const ParamsWithTierSchema = z.object({
  tier: z.enum(["BASIC", "PRO", "ENTERPRISE"]),
});

// ═══════════════════════════════════════════════════════════════
// Shared schemas (used by both models)
// ═══════════════════════════════════════════════════════════════

export const ValidateLimitsSchema = z.object({
  operation: z.enum(["CREATE_PROJECT", "ADD_TEAM_MEMBER", "UPLOAD_MEDIA"]),
  amount: z.number().min(1).default(1),
});

export const SuspendSubscriptionSchema = z.object({
  reason: SecureSchemas.userName,
});

export const EndTrialSchema = z.object({
  reason: SecureSchemas.userName,
});

export const ConvertTrialSchema = z.object({
  billingCycle: BillingCycleSchema.default("monthly"),
});

export const ExpiringTrialsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(30).optional().default(1),
});
