/**
 * @file accountLifecycleTypes.ts
 * @description The administrator profile the administrators' list returns, and its filters.
 * @layer infrastructure
 */

import type { AdminRole } from "@shared/types";

export interface AccountProfile {
  id: string;
  email: string;
  name: string;
  role: AdminRole;
  isActive: boolean;
  emailVerified: boolean;
  lastLoginAt: Date | null;
  mfaEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
  sessionCount: number;
  lastActivity: Date | null;
}

export interface AccountFilters {
  role?: AdminRole;
  isActive?: boolean;
  emailVerified?: boolean;
  mfaEnabled?: boolean;
  lastLoginAfter?: Date;
  lastLoginBefore?: Date;
  createdAfter?: Date;
  createdBefore?: Date;
  search?: string; // Search by email or name
}
