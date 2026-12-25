/**
 * @file OpenidClientHandshakeProbe.ts
 * @description Production adapter for the OIDC handshake probe port. Per canon
 *   `oidc-client-secret-validation-clientcredentialsgrant`, real validation
 *   of `clientSecret` requires hitting the token endpoint: the discovery only
 *   fetches the public well-known metadata and does NOT authenticate the
 *   client. This adapter chains both:
 *     1. `discoverIdentityProvider(...)`, which validates issuerUrl and builds the Configuration
 *     2. `openidClient.clientCredentialsGrant(config)`, which authenticates clientSecret
 *        against the IdP's token endpoint per RFC 6749 §5.2
 *   Returns `{ validated: "strict" }` on full validation; `{ validated: "partial" }`
 *   when the IdP rejects `client_credentials` grant with `unsupported_grant_type`.
 *   Any other error (`invalid_client`, network/timeout, malformed metadata)
 *   propagates as a rejection, and the use case maps it to VALIDATION_FAILED. An address that is
 *   not of the public internet rejects with the refusal itself, not with the library's wrapping.
 *   Token returned by clientCredentialsGrant is intentionally discarded; never
 *   logged or persisted.
 * @layer infrastructure
 */

import * as openidClient from "openid-client";
import type {
  OidcHandshakeProbe,
  OidcHandshakeResult,
} from "@core/auth/ReplaceOidcClientSecretUseCase.js";
import {
  discoverIdentityProvider,
  egressRefusalOf,
  type IdentityProviderClient,
} from "./identityProviderClient.js";

/** Whether the provider answered that it does not issue tokens by the client's own credentials. */
function refusesTheGrant(error: unknown): boolean {
  return error instanceof Error && "error" in error && error.error === "unsupported_grant_type";
}

export class OpenidClientHandshakeProbe implements OidcHandshakeProbe {
  /**
   * @method discover
   * @description Proves a client secret against the provider's token endpoint.
   * @param input - The client, its secret and its issuer
   * @returns Whether the secret was proved, or could not be because the provider refuses the grant
   */
  async discover(input: IdentityProviderClient): Promise<OidcHandshakeResult> {
    try {
      const config = await discoverIdentityProvider(input);
      // Token returned here is intentionally not assigned to a logger-reachable
      // variable: out of scope after this statement. Discarded by GC.
      await openidClient.clientCredentialsGrant(config);
      return { validated: "strict" };
    } catch (error: unknown) {
      if (refusesTheGrant(error)) {
        // IdP doesn't allow client_credentials (common for SSO-only configs).
        // Validation is partial; caller decides what to do.
        return { validated: "partial", reason: "unsupported_grant_type" };
      }
      throw egressRefusalOf(error) ?? error;
    }
  }
}
