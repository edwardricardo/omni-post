/**
 * @file oidcCallbackAnswer.test.ts
 * @description What the OIDC callback answers once the provider has vouched for a user: the
 *   provider's profile, marked as needing provisioning, whether or not an administrator holds the
 *   same e-mail. It opens no session: it sets no cookie, issues no token and never reads an
 *   administrator's credentials. The route plugin runs as `helpers/ssoApp.ts` builds it;
 *   `openid-client` is a double.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InMemoryAdminUserRepository } from "../helpers/InMemoryAdminUserRepository.js";
import { ACCOUNT_ID, closeSsoApp, makeSsoApp } from "../helpers/ssoApp.js";

// `env.ts` calls `process.loadEnvFile()` on import, which would add an env file's variables to the
// fixture; vi.hoisted installs the spy before any import of this file can load env.ts.
vi.hoisted(() => vi.spyOn(process, "loadEnvFile").mockImplementation(() => undefined));

const { fetchUserInfo } = vi.hoisted(() => ({ fetchUserInfo: vi.fn() }));

vi.mock("openid-client", () => ({
  customFetch: Symbol("customFetch"),
  discovery: vi.fn(async () => ({ issuer: "https://idp.example.test" })),
  randomPKCECodeVerifier: vi.fn(() => "verifier-1"),
  calculatePKCECodeChallenge: vi.fn(async () => "challenge-1"),
  buildAuthorizationUrl: vi.fn(
    (_configuration: unknown, parameters: Record<string, string>) =>
      new URL(`https://idp.example.test/authorize?${new URLSearchParams(parameters).toString()}`)
  ),
  authorizationCodeGrant: vi.fn(async () => ({
    access_token: "access-1",
    claims: () => ({ sub: "subject-1" }),
  })),
  fetchUserInfo,
  skipSubjectCheck: Symbol("skipSubjectCheck"),
}));

const EMAIL = "person@example.test";

/** The user as the provider describes it, with both names unless a case removes them. */
function makeUserInfo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sub: "subject-1",
    email: EMAIL,
    given_name: "Ada",
    family_name: "Lovelace",
    ...overrides,
  };
}

/** The answer to a user the provider vouched for, with the names the provider gave. */
function makeAnswer(names: Record<string, string> = {}): Record<string, unknown> {
  return {
    ssoAuthenticated: true,
    email: EMAIL,
    sub: "subject-1",
    ...names,
    requiresProvisioning: true,
  };
}

/** Runs a sign-in from its start to the provider's callback, over the administrators given. */
async function completeSignIn(administrators: InMemoryAdminUserRepository) {
  const { app } = await makeSsoApp({ administrators });
  const login = await app.inject({ method: "GET", url: `/customer/auth/oidc/${ACCOUNT_ID}/login` });
  const state = new URL(login.headers.location ?? "").searchParams.get("state") ?? "";
  const response = await app.inject({
    method: "GET",
    url: `/customer/auth/oidc/${ACCOUNT_ID}/callback?code=code-1&state=${state}`,
  });
  return {
    status: response.statusCode,
    body: response.json() as unknown,
    cookies: response.cookies,
  };
}

describe("the answer of the OIDC callback to a user the provider vouched for", () => {
  let administrators: InMemoryAdminUserRepository;

  beforeEach(() => {
    administrators = new InMemoryAdminUserRepository();
    fetchUserInfo.mockReset().mockResolvedValue(makeUserInfo());
  });

  afterEach(closeSsoApp);

  it("answers the provider's profile as needing provisioning when nobody holds the e-mail", async () => {
    const answered = await completeSignIn(administrators);

    expect(answered).toEqual({
      status: 200,
      body: makeAnswer({ firstName: "Ada", lastName: "Lovelace" }),
      cookies: [],
    });
  });

  it("leaves out the names the provider does not give", async () => {
    fetchUserInfo.mockResolvedValue(
      makeUserInfo({ given_name: undefined, family_name: undefined })
    );

    const answered = await completeSignIn(administrators);

    expect(answered).toEqual({ status: 200, body: makeAnswer(), cookies: [] });
  });

  it("answers the same, sets no cookie and reads no credentials when an administrator holds the e-mail", async () => {
    await administrators.create({
      email: EMAIL,
      passwordHash: "fixture-hash",
      name: "Administrator",
      roleId: "role-admin",
    });
    const readCredentials = vi.spyOn(administrators, "findCredentialsByEmail");

    const answered = await completeSignIn(administrators);

    expect(answered).toEqual({
      status: 200,
      body: makeAnswer({ firstName: "Ada", lastName: "Lovelace" }),
      cookies: [],
    });
    expect(readCredentials).not.toHaveBeenCalled();
  });
});
