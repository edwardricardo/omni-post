/**
 * @file jsonFetch.ts
 * @description The JSON fetch helper of the portal's backend proxy: it sends the
 *              session cookie, parses a successful body, and turns a failed answer
 *              into the portal's `ApiError` through `ApiError.fromResponse`, so the
 *              global MutationCache.onError handler captures it with structured
 *              context.
 * @layer infrastructure
 */

import { ApiError } from "@packages/api-errors";

/**
 * @description Requests a JSON endpoint through the portal's backend proxy with the session
 *              cookie, and parses the body.
 * @param url - The proxied URL, beginning with `/api/backend`
 * @param init - Standard fetch options, spread over the credentials default
 * @returns The parsed body, typed as the caller declares
 */
export async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  return res.json() as Promise<T>;
}
