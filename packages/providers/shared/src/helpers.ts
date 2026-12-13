/**
 * @file helpers.ts
 * @description Stateless composition helpers used by concrete provider adapters
 *   (XAdapter, TelegramAdapter, etc.). Adapters implement the `ProviderAdapter`
 *   interface from `@ports/core` and compose these helpers as needed:
 *   - `validateCredentialStructure` — runtime check for required credential fields
 *   - `mapErrorToPublishError` — HTTP status → PublishError discriminant
 *
 *   Canon: composition over inheritance.
 * @layer infrastructure
 */
import type { Result, PublishError } from "@shared/types";
import { ok, err } from "@shared/types";
import type { Logger } from "pino";

// ─── Credential validation ──────────────────────────────────────────────────

/**
 * @function validateCredentialStructure
 * @description Runtime check: every required field is non-empty.
 *   Type-system guarantees the shape; this helper guarantees the values.
 * @param credentials - The credentials to check
 * @param requiredFields - The fields that must hold a non-empty value
 * @param logger - Receives a warning naming the first missing field, when given
 * @param providerId - The provider the warning names, when given
 * @returns The credentials cast to the concrete type, or AUTH_INVALID
 */
export function validateCredentialStructure<TCredentials extends Record<string, unknown>>(
  credentials: unknown,
  requiredFields: (keyof TCredentials)[],
  logger?: Logger,
  providerId?: string
): Result<TCredentials, "AUTH_INVALID"> {
  if (!credentials || typeof credentials !== "object") {
    return err("AUTH_INVALID");
  }
  const creds = credentials as TCredentials;
  for (const field of requiredFields) {
    if (!creds[field]) {
      logger?.warn(
        `Missing required credential field: ${String(field)}${
          providerId ? ` for ${providerId}` : ""
        }`
      );
      return err("AUTH_INVALID");
    }
  }
  return ok(creds);
}

// ─── Error mapping ───────────────────────────────────────────────────────────

/**
 * @function mapErrorToPublishError
 * @description Maps HTTP status / error code to PublishError discriminant.
 *   429 → RATE_LIMIT, 401/403 → AUTH, 4xx → VALIDATION, 5xx → NETWORK.
 * @param error - What the provider call raised
 * @returns The discriminant; NETWORK for a non-Error, a 5xx and an Error with no status
 */
export function mapErrorToPublishError(error: unknown): PublishError {
  if (!(error instanceof Error)) {
    return "NETWORK";
  }
  const e = error as Error & { status?: number; code?: string };
  if (e.status === 429 || e.code === "RATE_LIMIT_EXCEEDED") {
    return "RATE_LIMIT";
  }
  if (e.status === 401 || e.status === 403) {
    return "AUTH";
  }
  if (e.status && e.status >= 400 && e.status < 500) {
    return "VALIDATION";
  }
  if (e.status && e.status >= 500) {
    return "NETWORK";
  }
  return "NETWORK";
}
