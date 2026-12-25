/**
 * @file oidcProviderTimeout.test.ts
 * @description Each request a sign-in makes to an OpenID Connect provider ends after thirty seconds
 *   with no answer. The library is the real one over a provider of doubles, which answers up to the
 *   request a case leaves hanging; the case ends that request's limit instead of waiting for it.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSsoApp, makeOidcConfiguration, makeSsoApp, ACCOUNT_ID } from "../helpers/ssoApp.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

const LIMIT_MS = 30_000;
const ISSUER = makeOidcConfiguration().issuerUrl;

/** What the provider answers to a discovery. */
const METADATA = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  userinfo_endpoint: `${ISSUER}/userinfo`,
  jwks_uri: `${ISSUER}/jwks`,
  response_types_supported: ["code"],
  code_challenge_methods_supported: ["S256"],
};

describe("an OpenID Connect provider that does not answer", () => {
  const limits: { milliseconds: number; end: () => void }[] = [];

  beforeEach(() => {
    limits.length = 0;
    vi.spyOn(AbortSignal, "timeout").mockImplementation((milliseconds) => {
      const controller = new AbortController();
      const end = (): void =>
        controller.abort(new DOMException("The operation timed out", "TimeoutError"));
      limits.push({ milliseconds, end });
      return controller.signal;
    });
  });

  afterEach(async () => {
    // This spy alone: restoring every mock would put back the hoisted one that keeps env files out.
    vi.mocked(AbortSignal.timeout).mockRestore();
    vi.unstubAllGlobals();
    await closeSsoApp();
  });

  it.each([
    ["the code is never exchanged", "/token", 3],
    ["the user's data never arrives", "/userinfo", 4],
  ])("ends the sign-in with the timeout when %s", async (_what, hangs, requests) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const { pathname } = new URL(String(input));
        if (pathname.startsWith("/.well-known/")) return Response.json(METADATA);
        if (pathname !== hangs) {
          return Response.json({ access_token: "access-1", token_type: "bearer" });
        }
        return new Promise<Response>((_resolve, reject) => {
          const { signal } = init ?? {};
          signal?.addEventListener("abort", () => reject(signal.reason));
          if (!signal) reject(new Error("the request carries no limit"));
          limits.at(-1)?.end();
        });
      })
    );
    const { app } = await makeSsoApp();
    const login = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${ACCOUNT_ID}/login`,
    });
    const state = new URL(login.headers.location ?? "").searchParams.get("state") ?? "";

    const response = await app.inject({
      method: "GET",
      url: `/customer/auth/oidc/${ACCOUNT_ID}/callback?code=code-1&state=${state}`,
    });

    expect({ status: response.statusCode, body: response.json() }).toEqual({
      status: 401,
      body: { error: "operation timed out" },
    });
    expect(limits.map((limit) => limit.milliseconds)).toEqual(
      Array.from({ length: requests }, () => LIMIT_MS)
    );
  });
});
