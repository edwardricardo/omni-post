/**
 * @file administratorAdmission.test.ts
 * @description What the administrators' admission asks of a request whose session is live, through
 *              both guards that accept an administrator's token: the client's address, then the
 *              CSRF token of that session on a method that changes state. The guards, the token
 *              service, the policy and Fastify run for real; the stores are doubles. A refusal
 *              never runs the handler and never leaves a principal on the request.
 * @layer infrastructure
 */
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance, type HTTPMethods } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { err, ok } from "@shared/types";
import { SESSION_STATE, type BruteForceProtectionPort } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { AdministratorAddressPolicy } from "@core/compliance/AdministratorAddressPolicy.js";
import type { SecuritySettingsRepository } from "@core/domain/repositories/SecuritySettingsRepository.js";
import { AdminAuthService } from "../../../src/admin/auth/AdminAuthService.js";
import type { MfaService } from "../../../src/admin/auth/MfaService.js";
import { requireAdminAuth } from "../../../src/admin/auth/adminAuthMiddleware.js";
import { signCustomerAccessToken } from "../../../src/auth/customerJwt.js";
import { requireCustomerOrAdminAuth } from "../../../src/auth/customerOrAdminAuth.js";
import { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { IpaddrAddressRanges } from "../../../src/security/IpaddrAddressRanges.js";
import { FIXTURE_SESSION_ID, makeSessionStateDouble } from "../helpers/sessionStateDouble.js";
import { generateAdminToken } from "./adminTestHelper.js";

const OFFICE = "192.0.2.40";
const ELSEWHERE = "203.0.113.9";
const CSRF_TOKEN = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";
/** As long as the session's token, so only its content can refuse it. */
const ANOTHER_TOKEN = randomUUID();

const ADMINISTRATOR = generateAdminToken({
  id: "admin-1",
  email: "admin@example.test",
  name: "Admin One",
  role: "ADMIN",
});

type Settings = Awaited<ReturnType<SecuritySettingsRepository["findSingleton"]>>;

/** The stored settings with the list on, covering the office alone. */
const LIST_ON = ok({ ipAllowlistEnabled: true, ipAllowlist: ["192.0.2.0/24"] }) as Settings;

interface Case {
  readonly method?: HTTPMethods;
  readonly token?: string;
  readonly from?: string;
  readonly csrfToken?: string;
}

const GUARDS = [
  { name: "requireAdminAuth", guard: requireAdminAuth },
  { name: "requireCustomerOrAdminAuth", guard: requireCustomerOrAdminAuth },
] as const;

describe.each(GUARDS)("$name admits an administrator's request", ({ guard }) => {
  let app: FastifyInstance;
  let container: Container;
  let handlerRuns: number;
  let principal: boolean;
  const readSettings = vi.fn<() => Promise<Settings>>();
  const readSession = vi.fn<(query: unknown) => Promise<{ csrfToken: string } | null>>();

  beforeEach(() => {
    readSettings.mockReset().mockResolvedValue(LIST_ON);
    readSession.mockReset().mockResolvedValue({ csrfToken: CSRF_TOKEN });
    handlerRuns = 0;
    principal = false;
    container = new Container();
    container.registerInstance(
      TOKENS.AdminAuthService,
      new AdminAuthService(
        { adminSession: { findUnique: readSession } } as unknown as PrismaClient,
        {} as BruteForceProtectionPort,
        {} as MfaService
      )
    );
    container.registerInstance(TOKENS.AdminSessionState, makeSessionStateDouble());
    container.registerInstance(TOKENS.CustomerSessionState, makeSessionStateDouble());
    container.registerInstance(
      TOKENS.AdministratorAddressPolicy,
      new AdministratorAddressPolicy({ readAllowlist: readSettings }, new IpaddrAddressRanges())
    );
    app = Fastify({ logger: false });
    app.decorate("container", container);
    app.addHook("onSend", async (request, _reply, payload) => {
      principal = request.auth !== undefined;
      return payload;
    });
    app.route({
      method: ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"],
      url: "/guarded",
      preHandler: [guard],
      handler: async () => {
        handlerRuns += 1;
        return { ok: true };
      },
    });
  });

  afterEach(async () => {
    await app.close();
  });

  /** Sends one request; without a case's word, an administrator's GET from the office. */
  async function send({ method = "GET", token = ADMINISTRATOR, from = OFFICE, csrfToken }: Case) {
    const res = await app.inject({
      method: method as "GET",
      url: "/guarded",
      remoteAddress: from,
      headers: {
        authorization: `Bearer ${token}`,
        ...(csrfToken !== undefined && { "x-csrf-token": csrfToken }),
      },
    });
    const body = (res.body === "" ? {} : res.json()) as { code?: string; error?: object };
    return { status: res.statusCode, error: body.error ?? body.code, handlerRuns, principal };
  }

  const refusedWith = (code: string, message: string) => ({
    status: 403,
    error: { code, message },
    handlerRuns: 0,
    principal: false,
  });
  const ADMITTED = { status: 200, error: undefined, handlerRuns: 1, principal: true };
  const UNANSWERED = {
    status: 503,
    error: "TRANSIENT_FAILURE",
    handlerRuns: 0,
    principal: false,
  };
  const NOT_ALLOWED = refusedWith("IP_NOT_ALLOWED", "Access denied: IP not in allowlist");

  it("refuses an address outside the list, and admits one inside it", async () => {
    expect(await send({ from: ELSEWHERE })).toEqual(NOT_ALLOWED);
    expect(await send({})).toEqual(ADMITTED);
  });

  it("answers 503 while the settings cannot be read", async () => {
    readSettings.mockResolvedValue(err("DATABASE_ERROR"));

    expect(await send({})).toEqual(UNANSWERED);
  });

  it("answers 503 when nothing decides the address", async () => {
    container.registerInstance(TOKENS.AdministratorAddressPolicy, null);

    expect(await send({})).toEqual(UNANSWERED);
  });

  it("answers for the session before it reads the address", async () => {
    container.registerInstance(
      TOKENS.AdminSessionState,
      makeSessionStateDouble(ok(SESSION_STATE.SESSION_CLOSED))
    );

    const refused = await send({ from: ELSEWHERE });

    expect(refused).toMatchObject({ status: 401, error: { code: "SESSION_REVOKED" } });
    expect(readSettings).not.toHaveBeenCalled();
  });

  it("answers for the address before it reads the CSRF token", async () => {
    expect(await send({ method: "POST", from: ELSEWHERE })).toEqual(NOT_ALLOWED);
    expect(readSession).not.toHaveBeenCalled();
  });

  it.each(["GET", "HEAD", "OPTIONS"] as const)("asks for no CSRF token on %s", async (method) => {
    expect(await send({ method })).toEqual(ADMITTED);
    expect(readSession).not.toHaveBeenCalled();
  });

  describe.each(["POST", "PUT", "PATCH", "DELETE"] as const)("on %s", (method) => {
    it("admits the CSRF token of the session the access token names", async () => {
      expect(await send({ method, csrfToken: CSRF_TOKEN })).toEqual(ADMITTED);
      expect(readSession).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: FIXTURE_SESSION_ID } })
      );
    });

    it("refuses a request with no CSRF token", async () => {
      expect(await send({ method })).toEqual(refusedWith("CSRF_MISSING", "CSRF token required"));
    });

    it("refuses another token of the same length", async () => {
      expect(await send({ method, csrfToken: ANOTHER_TOKEN })).toEqual(
        refusedWith("CSRF_INVALID", "Invalid CSRF token")
      );
    });
  });

  it("refuses the token when the session's row is gone", async () => {
    readSession.mockResolvedValue(null);

    expect(await send({ method: "POST", csrfToken: CSRF_TOKEN })).toEqual(
      refusedWith("CSRF_INVALID", "Invalid CSRF token")
    );
  });

  it("answers 503 when the session's CSRF token cannot be read", async () => {
    readSession.mockRejectedValue(new Error("fixture: the store raised"));

    expect(await send({ method: "POST", csrfToken: CSRF_TOKEN })).toEqual(UNANSWERED);
  });
});

describe("requireCustomerOrAdminAuth and a Member", () => {
  it("asks a Member neither for the address nor for a CSRF token", async () => {
    const container = new Container();
    container.registerInstance(TOKENS.CustomerSessionState, makeSessionStateDouble());
    const app = Fastify({ logger: false });
    app.decorate("container", container);
    app.post("/guarded", { preHandler: [requireCustomerOrAdminAuth] }, async (request) => ({
      member: request.customerUser?.id,
    }));
    const token = signCustomerAccessToken({
      sub: "member-1",
      sid: FIXTURE_SESSION_ID,
      accountId: "account-1",
      roleId: "role-owner",
      roleName: "OWNER",
      permissions: [],
    });

    const res = await app.inject({
      method: "POST",
      url: "/guarded",
      remoteAddress: ELSEWHERE,
      headers: { authorization: `Bearer ${token}` },
    });
    await app.close();

    expect([res.statusCode, res.json()]).toEqual([200, { member: "member-1" }]);
  });
});
