/**
 * @file adminAuthRoutes.address.test.ts
 * @description The address check of the administrators' routes that no session stands behind, over
 *              HTTP: from an address outside the allowlist each one answers before its rate limit
 *              spends an attempt and before the service is reached, and the sign-out alone is
 *              served. The routes and the policy are the real ones; the service, the limiter and
 *              the settings are doubles.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { err, ok } from "@shared/types";
import { AdministratorAddressPolicy } from "@core/compliance/AdministratorAddressPolicy.js";
import type { SecuritySettings } from "@core/domain/repositories/SecuritySettingsRepository.js";
import { adminAuthRoutes } from "../../src/admin/auth/adminAuthRoutes.js";
import { Container } from "../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../src/infrastructure/container/types.js";
import { IpaddrAddressRanges } from "../../src/security/IpaddrAddressRanges.js";

// The limits are on whatever the run's environment says: the shared test environment turns them off.
vi.mock("../../src/config/env.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/config/env.js")>();
  return { ...original, env: { ...original.env, ENABLE_RATE_LIMITING: true } };
});

const OFFICE = "192.0.2.40";
const ELSEWHERE = "203.0.113.9";
const UUID = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";
const PASSWORD = "Fixture-Address-Pw-7m!";

const CHECKED = [
  ["/admin/auth/login", { email: "a@example.test", password: PASSWORD }],
  [
    "/admin/auth/password/change-required",
    { email: "a@example.test", currentPassword: "current", newPassword: PASSWORD },
  ],
  ["/admin/auth/refresh", { refreshToken: "refresh-token", csrfToken: UUID }],
  ["/admin/auth/password/reset", { email: "a@example.test" }],
  ["/admin/auth/password/reset/confirm", { token: UUID, newPassword: PASSWORD }],
] as const;

describe("The administrators' routes with no session, from outside the allowlist", () => {
  let app: FastifyInstance;
  const tryConsume = vi.fn(async () => ({ allowed: true }));
  /** Every method of the service the routes call refuses, so a request that reaches one shows. */
  const reached = vi.fn(async () => err("INVALID_CREDENTIALS"));
  const logout = vi.fn(async () => ok(true));

  beforeEach(async () => {
    vi.clearAllMocks();
    const settings = { ipAllowlistEnabled: true, ipAllowlist: [OFFICE] } as SecuritySettings;
    const container = new Container();
    container.registerInstance(TOKENS.AdminAuthService, {
      login: reached,
      changeRequiredPassword: reached,
      refreshToken: reached,
      initiatePasswordReset: reached,
      confirmPasswordReset: reached,
      logout,
    });
    container.registerInstance(TOKENS.PlatformCredentialService, {
      getCredential: async () => ok(null),
    });
    container.registerInstance(TOKENS.EmailPort, { send: async () => ok(undefined) });
    container.registerInstance(TOKENS.HttpRateLimiter, { tryConsume });
    container.registerInstance(
      TOKENS.AdministratorAddressPolicy,
      new AdministratorAddressPolicy(
        { readAllowlist: async () => ok(settings) },
        new IpaddrAddressRanges()
      )
    );
    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    app.decorate("container", container);
    await app.register(adminAuthRoutes);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  async function post(url: string, payload: object, remoteAddress: string) {
    const res = await app.inject({ method: "POST", url, payload, remoteAddress });
    return { status: res.statusCode, body: res.json() as { error?: unknown } };
  }

  it.each(CHECKED)("refuses %s, spends no attempt and reaches no service", async (url, body) => {
    const refused = await post(url, body, ELSEWHERE);

    expect(refused).toEqual({
      status: 403,
      body: {
        ok: false,
        error: { code: "IP_NOT_ALLOWED", message: "Access denied: IP not in allowlist" },
      },
    });
    expect(tryConsume).not.toHaveBeenCalled();
    expect(reached).not.toHaveBeenCalled();
  });

  it.each(CHECKED)("hands %s from inside the list to the service", async (url, body) => {
    await post(url, body, OFFICE);

    expect(reached).toHaveBeenCalledTimes(1);
  });

  it("spends one attempt of the sign-in from inside the list", async () => {
    const [url, body] = CHECKED[0];

    await post(url, body, OFFICE);

    expect(tryConsume).toHaveBeenCalledTimes(1);
  });

  it("serves the sign-out", async () => {
    const answer = await post("/admin/auth/logout", { refreshToken: "refresh-token" }, ELSEWHERE);

    expect(answer.status).toBe(200);
    expect(logout).toHaveBeenCalledWith("refresh-token");
  });
});
