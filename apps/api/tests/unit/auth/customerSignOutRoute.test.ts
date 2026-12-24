/**
 * @file customerSignOutRoute.test.ts
 * @description What `POST /auth/customer/logout` does with the refresh token, its one credential:
 *   the session it names is closed whether or not an access token comes with it, since that one may
 *   have expired by the time the Member signs out; and a token this API did not sign closes nothing.
 *   The route, the use case and the signer run for real over an in-memory store of closed sessions.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemorySessionRevocationAdapter } from "@adapters/cache-redis";
import { LogoutCustomerUseCase } from "@core/customer-auth/LogoutCustomerUseCase.js";
import type { SessionRevocationPort } from "@ports/core";
import { COMMON_ERRORS, RegisteredError, err, ok } from "@shared/types";
import { customerAuthRoutes } from "../../../src/auth/customerAuthRoutes.js";
import {
  signCustomerAccessToken,
  signCustomerRefreshToken,
} from "../../../src/auth/customerJwt.js";
import { env } from "../../../src/config/env.js";
import { CustomerTokenServiceAdapter } from "../../../src/infrastructure/adapters/CustomerTokenServiceAdapter.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";

const MEMBER_ID = "member-1";
const SESSION_ID = "member-session-1";
const SIGNED_OUT = {
  status: 200,
  body: { ok: true, data: { message: "Logged out successfully" } },
};

/** A refresh token of the session, signed with the given secret and life. */
function signRefresh(secret: string, expiresIn: number): string {
  const claims = { sub: MEMBER_ID, sessionId: SESSION_ID, type: "customer-refresh" };
  return jwt.sign(claims, secret, { algorithm: "HS256", expiresIn });
}

describe("POST /auth/customer/logout", () => {
  let app: FastifyInstance;
  let closed: InMemorySessionRevocationAdapter;

  beforeEach(async () => {
    closed = new InMemorySessionRevocationAdapter();
    const container = new Container();
    const unexercised = { execute: async () => ok({}) };
    for (const token of [
      TOKENS.RegisterCustomerUseCase,
      TOKENS.LoginCustomerUseCase,
      TOKENS.CompleteCustomerMfaLoginUseCase,
      TOKENS.RefreshCustomerTokenUseCase,
      TOKENS.RequestPasswordResetUseCase,
      TOKENS.ResetPasswordUseCase,
    ]) {
      container.registerInstance(token, unexercised);
    }
    container.registerInstance(
      TOKENS.LogoutCustomerUseCase,
      new LogoutCustomerUseCase(closed, new CustomerTokenServiceAdapter())
    );
    app = Fastify({ logger: false });
    app.decorate("container", container);
    await app.register(customerAuthRoutes);
  });

  afterEach(async () => {
    await app.close();
  });

  async function signOut(payload: Record<string, unknown>, accessToken?: string) {
    const res = await app.inject({
      method: "POST",
      url: "/auth/customer/logout",
      payload,
      ...(accessToken !== undefined && { headers: { authorization: `Bearer ${accessToken}` } }),
    });
    return { status: res.statusCode, body: res.json() as unknown };
  }

  it("closes the session of the refresh token with no access token", async () => {
    const answer = await signOut({ refreshToken: signCustomerRefreshToken(MEMBER_ID, SESSION_ID) });

    expect(answer).toEqual(SIGNED_OUT);
    expect(await closed.isRevoked(SESSION_ID)).toEqual(ok(true));
  });

  it("closes the session of the refresh token, never the one an access token beside it names", async () => {
    const accessToken = signCustomerAccessToken({
      sub: "member-2",
      sid: "member-session-2",
      accountId: "account-1",
      roleId: "role-owner",
      roleName: "OWNER",
      permissions: [],
    });

    await signOut({ refreshToken: signCustomerRefreshToken(MEMBER_ID, SESSION_ID) }, accessToken);

    expect(await closed.isRevoked(SESSION_ID)).toEqual(ok(true));
    expect(await closed.isRevoked("member-session-2")).toEqual(ok(false));
  });

  it("closes the session an expired refresh token names, which a newer one may still renew", async () => {
    const answer = await signOut({ refreshToken: signRefresh(env.CUSTOMER_JWT_SECRET, -60) });

    expect(answer).toEqual(SIGNED_OUT);
    expect(await closed.isRevoked(SESSION_ID)).toEqual(ok(true));
  });

  it.each([
    ["signed with another secret", () => signRefresh("fixture-secret-of-someone-else", 60)],
    ["that is no token", () => "not-a-token"],
    [
      "of the access kind",
      () =>
        signCustomerAccessToken({
          sub: MEMBER_ID,
          sid: SESSION_ID,
          accountId: "account-1",
          roleId: "role-owner",
          roleName: "OWNER",
          permissions: [],
        }),
    ],
  ])("answers 401 and closes nothing for a text %s", async (_case, makeToken) => {
    const answer = await signOut({ refreshToken: makeToken() });

    expect(answer).toMatchObject({ status: 401, body: { code: "UNAUTHORIZED" } });
    expect(await closed.isRevoked(SESSION_ID)).toEqual(ok(false));
  });

  it("answers 200 when the body carries no refresh token, since there is no session to close", async () => {
    expect(await signOut({})).toEqual(SIGNED_OUT);
  });

  it("answers 503 when the store of closed sessions does not take the marker", async () => {
    const silent: SessionRevocationPort = closed;
    silent.revoke = async () => err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));

    const answer = await signOut({ refreshToken: signCustomerRefreshToken(MEMBER_ID, SESSION_ID) });

    expect(answer).toMatchObject({ status: 503, body: { code: "TRANSIENT_FAILURE" } });
  });
});
