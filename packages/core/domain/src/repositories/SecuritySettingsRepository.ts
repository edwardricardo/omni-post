/**
 * @file SecuritySettingsRepository.ts
 * @description Port for the singleton `SecuritySettings` row (2FA toggle,
 *   session/password/login policies, IP allowlist).
 *
 *   Port-level error type is a string union (canon for @core/domain
 *   repository ports).
 * @layer domain
 */

import { type Result } from "@shared/types";

export type SecuritySettingsStoreError = "DATABASE_ERROR";

export interface SecuritySettings {
  id: string;
  require2FA: boolean;
  sessionTimeoutMinutes: number;
  maxLoginAttempts: number;
  passwordMinLength: number;
  requireUppercase: boolean;
  requireSpecialChar: boolean;
  ipAllowlistEnabled: boolean;
  ipAllowlist: string[];
  updatedAt: Date;
  updatedBy: string | null;
}

/** Whether the IP allowlist is on, and its entries. */
export type AllowlistState = Readonly<Pick<SecuritySettings, "ipAllowlistEnabled" | "ipAllowlist">>;

export interface SecuritySettingsRepository {
  /** Read the singleton row, or `null` when uninitialised. */
  findSingleton(): Promise<Result<SecuritySettings | null, SecuritySettingsStoreError>>;

  /** Read the IP allowlist alone, or `null` when the row is uninitialised. */
  readAllowlist(): Promise<Result<AllowlistState | null, SecuritySettingsStoreError>>;

  /** Create the singleton row with the caller-supplied id. */
  createDefault(id: string): Promise<Result<SecuritySettings, SecuritySettingsStoreError>>;

  /**
   * Apply a partial update to the singleton row only while its IP allowlist is still the one that
   * was read, so of two changes decided on the same read only one is stored. Answers the updated
   * row, or `null`, with nothing written, when the allowlist changed since the read.
   */
  updateWhileAllowlistIs(
    id: string,
    read: AllowlistState,
    fields: Partial<Omit<SecuritySettings, "id" | "updatedAt">>
  ): Promise<Result<SecuritySettings | null, SecuritySettingsStoreError>>;
}
