/**
 * @file adminSignOut.integration.test.ts
 * @description `POST /admin/auth/logout` over a real database: an administrator signs in through
 *              `POST /admin/auth/login`, signs out with the refresh token alone and can renew
 *              nothing afterwards, while the same administrator's session on another device stays
 *              open and renews. A sign-out whose audit row cannot be written leaves the session
 *              open, through the guarded client the composition root builds and whatever context is
 *              bound, so that the next one ends it and records it. The CSRF hook runs as the entry point registers it, before the
 *              routes, so its exemption of the route is part of what is proven. The brute-force
 *              port allows every attempt; no second factor is enrolled. Requires Postgres up
 *              (`pnpm db:up`).
 * @layer infrastructure
 */

import { describe, it, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import Fastify, { type FastifyInstance } from "fastify";
import { serializerCompiler, validatorCompiler } from "fastify-type-provider-zod";
import { ok } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import { tenantGuardWithGucBindingExtension } from "@infra/prisma/extensions/tenantGucBinding.js";
import { AdminAuthService } from "../../src/admin/auth/AdminAuthService.js";
import type { MfaService } from "../../src/admin/auth/MfaService.js";
import { adminAuthRoutes } from "../../src/admin/auth/adminAuthRoutes.js";
import { hashPassword } from "../../src/auth/passwordHashing.js";
import { hashRefreshToken } from "../../src/auth/refreshTokenHash.js";
import { Container } from "../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../src/infrastructure/container/types.js";
import { createCsrfMiddleware } from "../../src/security/csrfMiddleware.js";
import {
  ambientTenantContextProvider,
  withSystemContext,
} from "../../src/security/tenantContext.js";
import { createSeedPrismaClient, assertSeedChannelConfigured } from "./helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const PASSWORD = "Fixture-Sign-Out-Pw-5t!";

/** A brute-force port that allows every attempt: the subject here is the stored session. */
const permissiveBruteForce = {
  checkLoginAttempt: async () => ({ allowed: true, delaySeconds: 0, captchaRequired: false }),
  recordFailedAttempt: async () => undefined,
  recordSuccessfulAttempt: async () => undefined,
  unlockAccount: async () => false,
  unblockIp: async () => false,
  getStats: async () => ({
    lockedAccounts: 0,
    blockedIps: 0,
    recentFailures: 0,
    suspiciousActivities: 0,
  }),
};

/** No administrator here enrols a second factor, so a call to it is a defect of the case. */
const noSecondFactor = {
  verifyMfaToken: async () => {
    throw new Error("no administrator of this suite has a second factor");
  },
} as unknown as MfaService;

interface Tokens {
  readonly refreshToken: string;
  readonly csrfToken: string;
}

describe("Admin sign-out (integration)", () => {
  let prisma: PrismaClient;
  let app: FastifyInstance;
  let roleId: string;
  let passwordHash: string;
  let adminId: string;
  let email: string;
  const adminIds: string[] = [];

  before(async () => {
    prisma = createSeedPrismaClient();
    // Upsert rather than create: ADMIN is a shared seed row, and this suite must neither depend
    // on it pre-existing nor delete it on the way out.
    const role = await prisma.role.upsert({
      where: { name: "ADMIN" },
      update: {},
      create: { name: "ADMIN" },
    });
    roleId = role.id;
    passwordHash = await hashPassword(PASSWORD);

    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const container = new Container();
    container.registerInstance(
      TOKENS.AdminAuthService,
      new AdminAuthService(prisma, permissiveBruteForce, noSecondFactor)
    );
    container.registerInstance(TOKENS.PlatformCredentialService, {
      getCredential: async () => ok(null),
    });
    container.registerInstance(TOKENS.EmailPort, { send: async () => ok(undefined) });
    container.registerInstance(TOKENS.HttpRateLimiter, {
      tryConsume: async () => ({ allowed: true }),
    });
    app.decorate("container", container);
    app.addHook("preHandler", createCsrfMiddleware(prisma));
    await app.register(adminAuthRoutes);
    await app.ready();
  });

  // An administrator per case: a case reads every session and every sign-out of its administrator,
  // so the rows of another case would change its answer.
  beforeEach(async () => {
    email = `admin-sign-out-${randomUUID()}@test.invalid`;
    const admin = await prisma.adminUser.create({
      data: { email, name: "Sign Out", roleId, passwordHash, emailVerified: true },
    });
    adminId = admin.id;
    adminIds.push(admin.id);
  });

  after(async () => {
    await app?.close();
    await prisma.auditLog.deleteMany({ where: { userId: { in: adminIds } } });
    await prisma.adminSession.deleteMany({ where: { userId: { in: adminIds } } });
    await prisma.adminUser.deleteMany({ where: { id: { in: adminIds } } });
    await prisma.$disconnect();
  });

  /** One call of a route, with nothing but its body: no access token and no CSRF header. */
  async function post(url: string, payload: Record<string, unknown>) {
    const res = await app.inject({ method: "POST", url, payload });
    return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown> };
  }

  /** Signs the administrator in on one device and returns its tokens. */
  async function signIn(): Promise<Tokens> {
    const res = await post("/admin/auth/login", { email, password: PASSWORD });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    return (res.body.data as { tokens: Tokens }).tokens;
  }

  it("refuses to renew the session that signed out, and still renews the one on another device", async () => {
    const here = await signIn();
    const elsewhere = await signIn();

    const signedOut = await post("/admin/auth/logout", { refreshToken: here.refreshToken });
    const renewedHere = await post("/admin/auth/refresh", { ...here });
    const renewedElsewhere = await post("/admin/auth/refresh", { ...elsewhere });

    assert.deepEqual(signedOut, {
      status: 200,
      body: { ok: true, data: { message: "Logged out successfully" } },
    });
    assert.deepEqual(renewedHere, { status: 401, body: { ok: false, error: "SESSION_EXPIRED" } });
    assert.equal(renewedElsewhere.status, 200);
    const sessions = await prisma.adminSession.findMany({
      where: { userId: adminId },
      orderBy: { createdAt: "asc" },
      select: { isActive: true, revokeReason: true },
    });
    assert.deepEqual(sessions, [
      { isActive: false, revokeReason: "USER_LOGOUT" },
      { isActive: true, revokeReason: null },
    ]);
    const signOuts = await prisma.auditLog.findMany({
      where: { userId: adminId, action: "LOGOUT" },
      select: { actorType: true, success: true },
    });
    assert.deepEqual(signOuts, [{ actorType: "ADMIN", success: true }]);
  });

  for (const [bound, run] of [
    ["no context", <T>(work: () => Promise<T>) => work()],
    ["a system context", <T>(work: () => Promise<T>) => withSystemContext("test: sign-out", work)],
  ] as const) {
    it(`leaves the session open when the audit row cannot be written, and the next sign-out ends and records it, with ${bound} bound`, async () => {
      let failures = 1;
      const guarded = prisma
        .$extends(tenantGuardWithGucBindingExtension(prisma, ambientTenantContextProvider))
        .$extends({
          query: {
            auditLog: {
              async create({ args, query }) {
                if (failures > 0) {
                  failures -= 1;
                  throw new Error("the fixture's audit write fails");
                }
                return query(args);
              },
            },
          },
        }) as unknown as PrismaClient;
      const service = new AdminAuthService(guarded, permissiveBruteForce, noSecondFactor);
      const { refreshToken } = await signIn();
      const refreshTokenHash = hashRefreshToken(refreshToken);
      const recorded = () =>
        prisma.auditLog.count({ where: { userId: adminId, action: "LOGOUT" } });
      const stored = () =>
        prisma.adminSession.findUniqueOrThrow({
          where: { refreshTokenHash },
          select: { isActive: true, revokeReason: true },
        });
      const recordedBefore = await recorded();

      await assert.rejects(
        run(() => service.logout(refreshToken)),
        /audit write fails/
      );
      const afterFailure = await stored();
      const retried = await run(() => service.logout(refreshToken));

      assert.deepEqual(afterFailure, { isActive: true, revokeReason: null });
      assert.deepEqual(retried, { ok: true, value: true });
      assert.deepEqual(await stored(), { isActive: false, revokeReason: "USER_LOGOUT" });
      assert.equal((await recorded()) - recordedBefore, 1);
    });
  }
});
