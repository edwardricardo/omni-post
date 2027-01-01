/**
 * @file adminAuthMiddleware.sessionState.test.ts
 * @description The state of the session, read on every request an administrator's access token
 *              signs, through both guards that accept that token: `requireAdminAuth` and the
 *              administrator's arm of `requireCustomerOrAdminAuth`. The guards, the token service
 *              and Fastify run for real; only the store is a double. A refusal never runs the
 *              handler and never leaves a principal on the request.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import jwt, { type Algorithm } from "jsonwebtoken";
import { afterEach, describe, expect, it } from "vitest";
import { COMMON_ERRORS, RegisteredError, err, ok } from "@shared/types";
import { SESSION_STATE, type BruteForceProtectionPort, type SessionStatePort } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { AdminAuthService } from "../../../src/admin/auth/AdminAuthService.js";
import type { MfaService } from "../../../src/admin/auth/MfaService.js";
import { TokenService } from "../../../src/admin/auth/TokenService.js";
import { adminAuthConfig } from "../../../src/admin/auth/adminAuthConfig.js";
import { requireAdminAuth } from "../../../src/admin/auth/adminAuthMiddleware.js";
import { signCustomerAccessToken } from "../../../src/auth/customerJwt.js";
import { requireCustomerOrAdminAuth } from "../../../src/auth/customerOrAdminAuth.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { registerOpenAddressPolicy } from "../helpers/addressPolicyDouble.js";
import { makeSessionStateDouble } from "../helpers/sessionStateDouble.js";

const SESSION_ID = "admin-session-1";
const ADMIN_ID = "admin-1";

/** The claims of a valid access token, which each case changes one at a time. */
function makeClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: ADMIN_ID,
    sid: SESSION_ID,
    email: "admin@example.test",
    name: "Admin One",
    role: "ADMIN",
    type: "access",
    iat: now,
    exp: now + 900,
    ...overrides,
  };
}

/** Signs claims as an administrator's access token, under the access secret. */
function sign(claims: Record<string, unknown>, algorithm: Algorithm = "HS256"): string {
  const { issuer, audience, accessTokenSecret } = adminAuthConfig.jwt;
  const secret = algorithm === "none" ? "" : accessTokenSecret;
  return jwt.sign(claims, secret, { algorithm, issuer, audience });
}

/** Signs valid claims as an access token that differs from a valid one in what the case names. */
function signForeign(foreign: { issuer?: string; audience?: string; secret?: string }): string {
  const { issuer, audience, accessTokenSecret } = adminAuthConfig.jwt;
  const { secret, ...names } = { secret: accessTokenSecret, issuer, audience, ...foreign };
  return jwt.sign(makeClaims(), secret, { algorithm: "HS256", ...names });
}

/** What the guarded route did with one request. */
interface Observed {
  readonly status: number;
  readonly code: string | undefined;
  readonly handlerRuns: number;
  /** Whether the request carried a principal when its answer was sent. */
  readonly principal: boolean;
}

const GUARDS = [
  { name: "requireAdminAuth", guard: requireAdminAuth },
  { name: "requireCustomerOrAdminAuth", guard: requireCustomerOrAdminAuth },
] as const;

describe.each(GUARDS)("$name reads the state of the administrator's session", ({ guard }) => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  /** Sends one request with the token to a route behind the guard. */
  async function send(token: string, sessionState?: SessionStatePort): Promise<Observed> {
    const container = new Container();
    container.registerInstance(
      TOKENS.AdminAuthService,
      new AdminAuthService({} as PrismaClient, {} as BruteForceProtectionPort, {} as MfaService)
    );
    registerOpenAddressPolicy(container);
    if (sessionState !== undefined) {
      container.registerInstance(TOKENS.AdminSessionState, sessionState);
    }
    let handlerRuns = 0;
    let principal = false;
    app = Fastify({ logger: false });
    app.decorate("container", container);
    app.addHook("onSend", async (request, _reply, payload) => {
      principal = request.auth !== undefined;
      return payload;
    });
    app.get("/guarded", { preHandler: [guard] }, async () => {
      handlerRuns += 1;
      return { ok: true };
    });
    const res = await app.inject({
      method: "GET",
      url: "/guarded",
      headers: { authorization: `Bearer ${token}` },
    });
    const body = res.json() as { code?: string; error?: { code?: string } };
    return {
      status: res.statusCode,
      code: body.error?.code ?? body.code,
      handlerRuns,
      principal,
    };
  }

  it("lets the request through when the session is live, having asked about that session, subject and role", async () => {
    const sessionState = makeSessionStateDouble();

    const observed = await send(sign(makeClaims()), sessionState);

    expect(observed).toEqual({ status: 200, code: undefined, handlerRuns: 1, principal: true });
    expect(sessionState.queries).toEqual([
      { sessionId: SESSION_ID, subjectId: ADMIN_ID, role: "ADMIN" },
    ]);
  });

  it.each([
    [SESSION_STATE.SESSION_CLOSED, "SESSION_REVOKED"],
    [SESSION_STATE.SUBJECT_INACTIVE, "ACCOUNT_INACTIVE"],
    [SESSION_STATE.SUBJECT_GONE, "INVALID_TOKEN"],
    [SESSION_STATE.ROLE_CHANGED, "TOKEN_EXPIRED"],
  ])("refuses the request when the state is %s, with the code %s", async (state, code) => {
    const observed = await send(sign(makeClaims()), makeSessionStateDouble(ok(state)));

    expect(observed).toEqual({ status: 401, code, handlerRuns: 0, principal: false });
  });

  it("answers 503 and never runs the handler when the store does not answer", async () => {
    const unanswered = makeSessionStateDouble(
      err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE))
    );

    const observed = await send(sign(makeClaims()), unanswered);

    expect(observed).toEqual({
      status: 503,
      code: "TRANSIENT_FAILURE",
      handlerRuns: 0,
      principal: false,
    });
  });

  it("answers 503 and never runs the handler when the read raises", async () => {
    const raising: SessionStatePort = {
      read: async () => {
        throw new Error("fixture: the store raised");
      },
    };

    const observed = await send(sign(makeClaims()), raising);

    expect(observed).toMatchObject({ status: 503, handlerRuns: 0, principal: false });
  });

  it("answers 503 and never runs the handler when no store is registered", async () => {
    const observed = await send(sign(makeClaims()));

    expect(observed).toMatchObject({ status: 503, handlerRuns: 0, principal: false });
  });

  it.each([
    ["a token with no session", () => sign(makeClaims({ sid: undefined }))],
    ["a token whose session is empty", () => sign(makeClaims({ sid: "" }))],
    ["a token whose session is no string", () => sign(makeClaims({ sid: 7 }))],
    ["a token signed with HS384", () => sign(makeClaims(), "HS384")],
    ["a token signed with HS512", () => sign(makeClaims(), "HS512")],
    ["an unsigned token", () => sign(makeClaims(), "none")],
    [
      "a token signed with another secret",
      () => signForeign({ secret: "a-signing-secret-this-service-does-not-hold" }),
    ],
    ["a token of another issuer", () => signForeign({ issuer: "another-service" })],
    ["a token for another audience", () => signForeign({ audience: "another-service-clients" })],
    ["a refresh token", () => new TokenService().generateRefreshToken(ADMIN_ID, SESSION_ID, false)],
    [
      "a token of the refresh kind under the access secret",
      () => sign(makeClaims({ type: "refresh" })),
    ],
  ])("refuses %s before it reads any state", async (_kind, makeToken) => {
    const sessionState = makeSessionStateDouble();

    const observed = await send(makeToken(), sessionState);

    expect(observed).toEqual({
      status: 401,
      code: "INVALID_TOKEN",
      handlerRuns: 0,
      principal: false,
    });
    expect(sessionState.queries).toEqual([]);
  });
});

describe("requireAdminAuth and the customers' portal", () => {
  it("refuses a Member's access token", () => {
    const customerToken = signCustomerAccessToken({
      sub: "member-1",
      sid: "member-session-1",
      accountId: "account-1",
      roleId: "role-owner",
      roleName: "OWNER",
      permissions: [],
    });

    expect(new TokenService().verifyAccessToken(customerToken)).toEqual({
      ok: false,
      error: "INVALID_TOKEN",
    });
  });
});
