/**
 * @file customerRefreshRoute.test.ts
 * @description What `POST /customer/auth/refresh` answers for each outcome of the renewal. A store
 *   that does not answer is told apart from a refused token: the first is a 503 the caller may
 *   retry, the second a 401 that ends the session.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { err, ok, type Result } from "@shared/types";
import { customerAuthRoutes } from "../../../src/auth/customerAuthRoutes.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";

const RENEWED = { accessToken: "fixture-access-token", refreshToken: "fixture-refresh-token" };

describe("POST /customer/auth/refresh", () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  /** Asks for a renewal whose use case has the given outcome. */
  async function refresh(outcome: Result<unknown, string>) {
    const container = new Container();
    for (const token of [
      TOKENS.RegisterCustomerUseCase,
      TOKENS.LoginCustomerUseCase,
      TOKENS.CompleteCustomerMfaLoginUseCase,
      TOKENS.RefreshCustomerTokenUseCase,
      TOKENS.LogoutCustomerUseCase,
      TOKENS.RequestPasswordResetUseCase,
      TOKENS.ResetPasswordUseCase,
    ]) {
      container.registerInstance(token, { execute: async () => outcome });
    }
    app = Fastify({ logger: false });
    app.decorate("container", container);
    await app.register(customerAuthRoutes);
    const res = await app.inject({
      method: "POST",
      url: "/customer/auth/refresh",
      payload: { refreshToken: "fixture-presented-token" },
    });
    return { status: res.statusCode, body: res.json() as unknown };
  }

  it("answers the renewed tokens", async () => {
    expect(await refresh(ok(RENEWED))).toEqual({ status: 200, body: { ok: true, data: RENEWED } });
  });

  it.each([
    ["INVALID_TOKEN", 401, "Invalid or expired refresh token"],
    ["USER_NOT_FOUND", 401, "User not found"],
    ["USER_INACTIVE", 403, "Account is inactive"],
    ["UNAVAILABLE", 503, "Unable to renew the session right now. Please try again."],
    ["INTERNAL_ERROR", 500, "Internal server error"],
  ])("answers %s with %i", async (code, status, error) => {
    expect(await refresh(err(code))).toEqual({ status, body: { ok: false, error } });
  });
});
