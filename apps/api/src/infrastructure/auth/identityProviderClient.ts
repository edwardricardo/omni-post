/**
 * @file identityProviderClient.ts
 * @description How the API talks to an identity provider: the discovery of its endpoints, whose
 *   every later request goes only to the public internet and within a limit, and the refusal a
 *   failed request carries. A customer gives the issuer and the issuer's document gives the rest,
 *   so none of those addresses is trusted.
 * @layer infrastructure
 */
import { guardedFetch } from "@packages/egress";
import { HTTP_ERRORS, RegisteredError } from "@shared/types";
import * as openidClient from "openid-client";

/**
 * How long each request to an identity provider may take, in seconds. Thirty is the library's own
 * default (https://github.com/panva/openid-client/blob/v6.9.1/docs/interfaces/DiscoveryRequestOptions.md),
 * written here because a provider that never answers holds a request of the API for that long.
 */
const PROVIDER_TIMEOUT_SECONDS = 30;

/** The client an identity provider knows, and where the provider is. */
export interface IdentityProviderClient {
  readonly issuerUrl: string;
  readonly clientId: string;
  readonly clientSecret: string;
}

/**
 * The library's body as the platform's `fetch` declares it, which takes no absent value and no
 * bytes over a buffer that another thread may share.
 */
function bodyOf(body: openidClient.FetchBody): NonNullable<RequestInit["body"]> | null {
  return body instanceof Uint8Array ? new Uint8Array(body) : (body ?? null);
}

/**
 * @function discoverIdentityProvider
 * @description Reads the provider's endpoints and keys from its issuer. The library keeps the
 *   `fetch` and the limit in the configuration it returns, so the token, user-info and signing-key
 *   requests made with it carry both.
 * @param client - The client and its issuer
 * @returns The configuration the library's requests take
 */
export function discoverIdentityProvider(
  client: IdentityProviderClient
): Promise<openidClient.Configuration> {
  return openidClient.discovery(
    new URL(client.issuerUrl),
    client.clientId,
    client.clientSecret,
    undefined,
    {
      timeout: PROVIDER_TIMEOUT_SECONDS,
      [openidClient.customFetch]: (url, { body, ...options }) =>
        guardedFetch(url, { ...options, body: bodyOf(body) }),
    }
  );
}

/**
 * @function egressRefusalOf
 * @description Finds the refusal of a destination in a failure of the library, which wraps it in an
 *   error of its own whose text says nothing of it.
 * @param error - What the library raised
 * @returns The refusal, which names no address, or null when the failure is another one
 */
export function egressRefusalOf(error: unknown): RegisteredError | null {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (
      current instanceof RegisteredError &&
      current.code === HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code
    ) {
      return current;
    }
  }
  return null;
}
