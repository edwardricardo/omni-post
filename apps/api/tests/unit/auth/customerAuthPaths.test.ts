/**
 * @file customerAuthPaths.test.ts
 * @description Where a customer signs in: the session, second-factor and single sign-on routes are
 *   registered under `/customer/auth`, and the same routes under `/auth` reach no handler. The
 *   controls a path move could drop are held here too: the routes that need a session refuse a
 *   caller without one, and the credential routes fall under the strict rate-limit rule.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { customerAuthRoutes } from "../../../src/auth/customerAuthRoutes.js";
import { mfaRoutes } from "../../../src/auth/mfaRoutes.js";
import { oidcRoutes } from "../../../src/auth/oidcRoutes.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import {
  EXPENSIVE_ENDPOINT_RULES,
  RateLimitConfigs,
  STANDARD_ROUTE_RULES,
  selectHttpRateLimitRule,
} from "../../../src/security/httpRateLimitPreHandler.js";

type Method = "GET" | "POST";

/** Each route's method, its pattern under `/customer/auth` and its pattern under `/auth`. */
const ROUTES: ReadonlyArray<readonly [Method, string, string]> = [
  ["POST", "/customer/auth/register", "/auth/customer/register"],
  ["POST", "/customer/auth/login", "/auth/customer/login"],
  ["POST", "/customer/auth/login/mfa", "/auth/customer/login/mfa"],
  ["POST", "/customer/auth/logout", "/auth/customer/logout"],
  ["POST", "/customer/auth/refresh", "/auth/customer/refresh"],
  ["POST", "/customer/auth/request-password-reset", "/auth/customer/request-password-reset"],
  ["POST", "/customer/auth/reset-password", "/auth/customer/reset-password"],
  ["GET", "/customer/auth/me", "/auth/customer/me"],
  ["GET", "/customer/auth/mfa/status", "/auth/mfa/status"],
  ["POST", "/customer/auth/mfa/setup", "/auth/mfa/setup"],
  ["POST", "/customer/auth/mfa/verify-setup", "/auth/mfa/verify-setup"],
  ["POST", "/customer/auth/mfa/disable", "/auth/mfa/disable"],
  ["POST", "/customer/auth/mfa/regenerate-backup-codes", "/auth/mfa/regenerate-backup-codes"],
  ["GET", "/customer/auth/oidc/:accountId/login", "/auth/oidc/:accountId/login"],
  ["GET", "/customer/auth/oidc/:accountId/callback", "/auth/oidc/:accountId/callback"],
];

const SESSION_ROUTES = ROUTES.filter(([, path]) => path.endsWith("/me") || path.includes("/mfa/"));

const CREDENTIAL_ROUTES = [
  "/customer/auth/login",
  "/customer/auth/login/mfa",
  "/customer/auth/refresh",
];

const ACCOUNT_ID = "3f2b8c1e-6a4d-4e7f-9b0a-5c1d2e3f4a5b";

describe("the customer sign-in under /customer/auth", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    const container = new Container();
    for (const token of [
      TOKENS.RegisterCustomerUseCase,
      TOKENS.LoginCustomerUseCase,
      TOKENS.CompleteCustomerMfaLoginUseCase,
      TOKENS.RefreshCustomerTokenUseCase,
      TOKENS.LogoutCustomerUseCase,
      TOKENS.RequestPasswordResetUseCase,
      TOKENS.ResetPasswordUseCase,
      TOKENS.MfaService,
      TOKENS.AuditService,
      TOKENS.ConfigureOidcUseCase,
      TOKENS.EnableOidcSsoUseCase,
      TOKENS.DisableOidcSsoUseCase,
      TOKENS.GetOidcConfigurationQuery,
      TOKENS.OidcConfigurationRepository,
    ]) {
      container.registerInstance(token, {});
    }
    app = Fastify({ logger: false });
    app.decorate("container", container);
    await app.register(customerAuthRoutes);
    await app.register(mfaRoutes);
    await app.register(oidcRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it.each(ROUTES)("returns a registered route for %s %s", (method, path) => {
    expect(app.hasRoute({ method, url: path })).toBe(true);
  });

  it.each(ROUTES)(
    "returns the router's 404 for the pair of %s %s at %s",
    async (method, _, old) => {
      const url = old.replace(":accountId", ACCOUNT_ID);

      const res = await app.inject({ method, url, ...(method === "POST" && { payload: {} }) });

      // The router's own message: a handler of the single sign-on answers 404 too.
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ message: `Route ${method}:${url} not found` });
    }
  );

  it.each(SESSION_ROUTES)("returns 401 for %s %s given no session", async (method, path) => {
    const res = await app.inject({
      method,
      url: path,
      ...(method === "POST" && { payload: {} }),
    });

    expect(res.statusCode).toBe(401);
  });

  it.each(CREDENTIAL_ROUTES)("returns the AUTH rate-limit rule for %s", (path) => {
    const rules = [...STANDARD_ROUTE_RULES, ...EXPENSIVE_ENDPOINT_RULES];

    expect(selectHttpRateLimitRule(path, rules)?.config).toBe(RateLimitConfigs.AUTH);
  });
});
