/**
 * @file oidcProviderAddresses.test.ts
 * @description Where the requests of a single sign-on may go. The issuer is an address a customer
 *   gives, and the endpoints are addresses the issuer's own document gives: neither one that is not
 *   of the public internet receives a connection, in the sign-in and in the handshake that proves a
 *   new client secret. What the browser reads says that the address was refused and nothing else.
 *   The library and the guard are the real ones; the provider answers on the wire.
 * @layer infrastructure
 */
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_ERRORS } from "@shared/types";
import { OpenidClientHandshakeProbe } from "../../../src/infrastructure/auth/OpenidClientHandshakeProbe.js";
import { openInternalListener, type InternalListener } from "../helpers/internalListener.js";
import { ACCOUNT_ID, closeSsoApp, makeOidcConfiguration, makeSsoApp } from "../helpers/ssoApp.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

const ISSUER = "https://idp.example.test";
const REFUSED = HTTP_ERRORS.EGRESS_DESTINATION_REFUSED;

const provider = setupServer();

/** The provider's document, with every endpoint its own unless a case moves one. */
function publishDocument(endpoints: Record<string, string> = {}): void {
  provider.use(
    http.get(`${ISSUER}/.well-known/openid-configuration`, () =>
      HttpResponse.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
        ...endpoints,
      })
    ),
    http.post(`${ISSUER}/token`, () =>
      HttpResponse.json({ access_token: "access-1", token_type: "bearer" })
    )
  );
}

/** Runs a sign-in from its start to the provider's callback. */
async function completeSignIn() {
  const { app } = await makeSsoApp();
  const login = await app.inject({ method: "GET", url: `/customer/auth/oidc/${ACCOUNT_ID}/login` });
  const state = new URL(login.headers.location ?? "").searchParams.get("state") ?? "";
  return app.inject({
    method: "GET",
    url: `/customer/auth/oidc/${ACCOUNT_ID}/callback?code=code-1&state=${state}`,
  });
}

describe("a single sign-on whose provider gives an address that is not of the public internet", () => {
  let internal: InternalListener;

  beforeEach(async () => {
    internal = await openInternalListener();
    provider.listen({ onUnhandledFrame: "bypass" });
  });

  afterEach(async () => {
    provider.resetHandlers();
    provider.close();
    await closeSsoApp();
    await internal.close();
  });

  it("does not ask an internal issuer for its document when a sign-in starts", async () => {
    const issuerUrl = `https://${internal.authority}`;
    const { app } = await makeSsoApp({ oidc: makeOidcConfiguration({ issuerUrl }) });

    const login = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${ACCOUNT_ID}/login`,
    });

    expect(internal.connections()).toBe(0);
    expect([login.statusCode, login.json()]).toEqual([500, { error: REFUSED.message }]);
  });

  it.each(["token_endpoint", "userinfo_endpoint"])(
    "sends nothing to an internal %s the document names",
    async (endpoint) => {
      publishDocument({ [endpoint]: `https://${internal.authority}/` });

      const callback = await completeSignIn();

      expect(internal.connections()).toBe(0);
      expect([callback.statusCode, callback.json()]).toEqual([401, { error: REFUSED.message }]);
    }
  );

  it("refuses an internal issuer in the handshake that proves a client secret", async () => {
    const handshake = new OpenidClientHandshakeProbe().discover({
      issuerUrl: `https://${internal.authority}`,
      clientId: "client-1",
      clientSecret: "client-secret-1",
    });

    await expect(handshake).rejects.toMatchObject({
      code: REFUSED.code,
      message: REFUSED.message,
    });
    expect(internal.connections()).toBe(0);
  });

  it("sends no client secret to an internal token endpoint the document names", async () => {
    publishDocument({ token_endpoint: `https://${internal.authority}/` });

    const handshake = new OpenidClientHandshakeProbe().discover({
      issuerUrl: ISSUER,
      clientId: "client-1",
      clientSecret: "client-secret-1",
    });

    await expect(handshake).rejects.toMatchObject({
      code: REFUSED.code,
      message: REFUSED.message,
    });
    expect(internal.connections()).toBe(0);
  });
});
