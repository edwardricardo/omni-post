/**
 * @file customerAuthMiddleware.sessionState.test.ts
 * @description The state of the session, read on every request a Member's access token signs,
 *              through both guards that accept that token: `requireClientAuth` and the Member's arm
 *              of `requireCustomerOrAdminAuth`. The guards, the signer and Fastify run for real;
 *              only the store is a double. An admitted request reaches its handler with its
 *              principal and inside its Organization's tenant context; a refusal runs no handler,
 *              leaves no principal, and says nothing of why.
 * @layer infrastructure
 */
import Fastify, { type FastifyInstance } from "fastify";
import jwt, { type SignOptions } from "jsonwebtoken";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMMON_ERRORS, RegisteredError, err, ok } from "@shared/types";
import { SESSION_STATE, type SessionStatePort } from "@ports/core";
import { requireClientAuth } from "../../../src/auth/customerAuthMiddleware.js";
import { signCustomerRefreshToken } from "../../../src/auth/customerJwt.js";
import { requireCustomerOrAdminAuth } from "../../../src/auth/customerOrAdminAuth.js";
import { env } from "../../../src/config/env.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { getTenantContext } from "../../../src/security/tenantContext.js";
import { makeSessionStateDouble } from "../helpers/sessionStateDouble.js";

const SESSION_ID = "member-session-1";
const MEMBER_ID = "member-1";
const ACCOUNT_ID = "account-1";
const ROLE_ID = "role-owner";

/** The claims of a valid access token, which each case changes one at a time. */
function makeClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const now = Math.floor(Date.now() / 1000);
  return {
    sub: MEMBER_ID,
    sid: SESSION_ID,
    accountId: ACCOUNT_ID,
    roleId: ROLE_ID,
    roleName: "OWNER",
    permissions: ["post:read"],
    type: "customer",
    iat: now,
    exp: now + 900,
    ...overrides,
  };
}

/** Signs claims as a Member's access token, with the signer's settings a case changes. */
function sign(claims: Record<string, unknown>, settings: SignOptions = {}): string {
  const secret = settings.algorithm === "none" ? "" : env.CUSTOMER_JWT_SECRET;
  return jwt.sign(claims, secret, {
    algorithm: "HS256",
    issuer: "omnipost-customer",
    audience: "omnipost-customer-api",
    ...settings,
  });
}

/** What the guarded route did with one request. */
interface Observed {
  readonly status: number;
  readonly body: unknown;
  readonly handlerRuns: number;
  /** Whether the request carried a principal when its answer was sent. */
  readonly principal: boolean;
  /** How many times the administrators' verifier was asked about the token. */
  readonly administratorChecks: number;
}

const GUARDS = [
  { name: "requireClientAuth", guard: requireClientAuth },
  { name: "requireCustomerOrAdminAuth", guard: requireCustomerOrAdminAuth },
] as const;

describe.each(GUARDS)("$name reads the state of the Member's session", ({ guard }) => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  /**
   * Sends one request with the token to a route behind the guard, on a server with a container
   * unless the case leaves it out.
   */
  async function send(
    token: string,
    sessionState?: SessionStatePort,
    { withContainer = true }: { readonly withContainer?: boolean } = {}
  ): Promise<Observed> {
    const administrators = { verifyAccessToken: vi.fn(() => err("INVALID_TOKEN" as const)) };
    const container = new Container();
    container.registerInstance(TOKENS.AdminAuthService, administrators);
    if (sessionState !== undefined) {
      container.registerInstance(TOKENS.CustomerSessionState, sessionState);
    }
    let handlerRuns = 0;
    let principal = false;
    app = Fastify({ logger: false });
    if (withContainer) app.decorate("container", container);
    app.addHook("onSend", async (request, _reply, payload) => {
      principal = request.customerUser !== undefined || request.auth !== undefined;
      return payload;
    });
    app.get("/guarded", { preHandler: [guard] }, async (request) => {
      handlerRuns += 1;
      return { customerUser: request.customerUser, tenant: getTenantContext() ?? null };
    });
    const res = await app.inject({
      method: "GET",
      url: "/guarded",
      headers: { authorization: `Bearer ${token}` },
    });
    return {
      status: res.statusCode,
      body: res.json(),
      handlerRuns,
      principal,
      administratorChecks: administrators.verifyAccessToken.mock.calls.length,
    };
  }

  /** A store whose answer arrives in a later turn of the event loop, as a real one's does. */
  function answeringLater(double: SessionStatePort): SessionStatePort {
    return {
      read: async (query) => {
        await new Promise((resolve) => setImmediate(resolve));
        return double.read(query);
      },
    };
  }

  it("runs the handler with the principal and inside the tenant context when the session is live", async () => {
    const sessionState = makeSessionStateDouble();

    const observed = await send(sign(makeClaims()), answeringLater(sessionState));

    expect(observed).toMatchObject({ status: 200, handlerRuns: 1, principal: true });
    expect(observed.body).toEqual({
      customerUser: {
        id: MEMBER_ID,
        accountId: ACCOUNT_ID,
        roleId: ROLE_ID,
        roleName: "OWNER",
        permissions: ["post:read"],
      },
      tenant: { accountId: ACCOUNT_ID },
    });
    expect(sessionState.queries).toEqual([
      { sessionId: SESSION_ID, subjectId: MEMBER_ID, role: ROLE_ID, accountId: ACCOUNT_ID },
    ]);
  });

  it("reads the state inside the tenant context of the Organization the token names", async () => {
    const contexts: unknown[] = [];
    const recording: SessionStatePort = {
      read: async () => {
        contexts.push(getTenantContext());
        return ok(SESSION_STATE.LIVE);
      },
    };

    await send(sign(makeClaims()), recording);

    expect(contexts).toEqual([{ accountId: ACCOUNT_ID }]);
  });

  it.each([
    SESSION_STATE.SESSION_CLOSED,
    SESSION_STATE.SUBJECT_INACTIVE,
    SESSION_STATE.SUBJECT_GONE,
    SESSION_STATE.ROLE_CHANGED,
  ])("refuses the request when the state is %s, as it refuses a forged token", async (state) => {
    const forged = await send("not-a-token", makeSessionStateDouble());
    await app?.close();

    const observed = await send(sign(makeClaims()), makeSessionStateDouble(ok(state)));

    expect(observed).toMatchObject({
      status: 401,
      handlerRuns: 0,
      principal: false,
      administratorChecks: 0,
    });
    expect(observed.body).toEqual(forged.body);
  });

  it("answers 503 and never runs the handler when the store does not answer", async () => {
    const unanswered = makeSessionStateDouble(
      err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE))
    );

    const observed = await send(sign(makeClaims()), unanswered);

    expect(observed).toMatchObject({
      status: 503,
      body: { code: "TRANSIENT_FAILURE" },
      handlerRuns: 0,
      principal: false,
      administratorChecks: 0,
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

  it("answers 503 and never runs the handler when the server has no container", async () => {
    const observed = await send(sign(makeClaims()), undefined, { withContainer: false });

    expect(observed).toMatchObject({ status: 503, handlerRuns: 0, principal: false });
  });

  it.each([
    ["a token with no session", () => sign(makeClaims({ sid: undefined }))],
    ["a token whose session is empty", () => sign(makeClaims({ sid: "" }))],
    ["a token whose session is no string", () => sign(makeClaims({ sid: 7 }))],
    ["a token signed with HS384", () => sign(makeClaims(), { algorithm: "HS384" })],
    ["a token signed with HS512", () => sign(makeClaims(), { algorithm: "HS512" })],
    ["an unsigned token", () => sign(makeClaims(), { algorithm: "none" })],
    ["a token of another issuer", () => sign(makeClaims(), { issuer: "another-issuer" })],
    ["a token for another audience", () => sign(makeClaims(), { audience: "another-audience" })],
    ["a refresh token", () => signCustomerRefreshToken(MEMBER_ID, SESSION_ID)],
    ["a token of another kind", () => sign(makeClaims({ type: "customer-refresh" }))],
  ])("refuses %s before it reads any state", async (_kind, makeToken) => {
    const sessionState = makeSessionStateDouble();

    const observed = await send(makeToken(), sessionState);

    expect(observed).toMatchObject({ status: 401, handlerRuns: 0, principal: false });
    expect(sessionState.queries).toEqual([]);
  });
});
