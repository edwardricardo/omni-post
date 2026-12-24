/**
 * @file api.ts
 * @description Internal fetch helpers for SSO configuration endpoints.
 * @layer infrastructure
 */

import type { ConfigureOidcInput, OidcConfig } from "./types";

/**
 * @description Reads the account's OIDC configuration.
 * @returns The configuration, or `null` when there is none or it cannot be read
 */
export async function fetchOidcConfig(): Promise<OidcConfig | null> {
  const res = await fetch("/api/backend/oidc/config", {
    credentials: "include",
    cache: "no-store",
  });
  if (!res.ok) return null;
  const body = (await res.json()) as { ok: boolean; data?: OidcConfig };
  return body.ok && body.data ? body.data : null;
}

/**
 * @description Saves the account's OIDC configuration.
 * @param input - The provider's address, the client's credentials and the claims to read
 * @returns The stored configuration; it throws when the API refuses it
 */
export async function configureOidc(input: ConfigureOidcInput): Promise<OidcConfig> {
  const res = await fetch("/api/backend/oidc/config", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error("Failed to configure OIDC");
  const body = (await res.json()) as { ok: boolean; data?: OidcConfig };
  if (!body.ok || !body.data) throw new Error("OIDC configuration failed");
  return body.data;
}

/** @description Turns OIDC sign-on on for the account; it throws when the API refuses. */
export async function enableOidc(): Promise<void> {
  const res = await fetch("/api/backend/oidc/enable", {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to enable OIDC SSO");
}

/** @description Turns single sign-on off for the account; it throws when the API refuses. */
export async function disableSso(): Promise<void> {
  const res = await fetch("/api/backend/oidc/disable", {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) throw new Error("Failed to disable SSO");
}
