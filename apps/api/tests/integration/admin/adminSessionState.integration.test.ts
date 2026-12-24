/**
 * @file adminSessionState.integration.test.ts
 * @description An administrator's access token against the running application and a real database:
 *              the token the live sign-in issued is refused on its next request once its session is
 *              signed out, its administrator deactivated or its role changed, though it has not
 *              expired; a token that names no session, or that another key or algorithm signed, is
 *              refused; and the renewal serves the new role and refuses an inactive administrator.
 *              The last case counts the statements the check sends to the database. Requires
 *              Postgres and Redis up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import type { FastifyInstance } from "fastify";
import jwt, { type Algorithm } from "jsonwebtoken";
import type { PrismaClient } from "@infra/prisma";
import { SESSION_STATE } from "@ports/core";
import { adminAuthConfig } from "../../../src/admin/auth/adminAuthConfig.js";
import { signCustomerAccessToken } from "../../../src/auth/customerJwt.js";
import { createApp } from "../../../src/index.js";
import { PrismaAdminSessionStateAdapter } from "../../../src/infrastructure/adapters/PrismaAdminSessionStateAdapter.js";
import {
  makeAdministratorFixtures,
  type AdministratorFixture,
  type AdministratorSession,
} from "../helpers/administratorFixtures.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
  resolveSeedDatabaseUrl,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

/** The claims of an access token this suite signs itself. */
type Claims = Record<string, unknown>;

describe("The state of an administrator's session on every request (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const administrators = makeAdministratorFixtures(prisma);
  let app: FastifyInstance;
  let administrator: AdministratorFixture;
  let session: AdministratorSession;

  before(async () => {
    app = await createApp();
    await app.ready();
  });

  // An administrator per case: every case ends the session, the administrator or its role.
  beforeEach(async () => {
    administrator = await administrators.create("ADMIN");
    session = await administrators.signIn(app, administrator);
  });

  after(async () => {
    await app?.close();
    await administrators.remove();
    await prisma.$disconnect();
  });

  /** One request to a guarded route with an access token. */
  async function request(accessToken: string) {
    const res = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      headers: { authorization: `Bearer ${accessToken}` },
    });
    const body = res.json() as { error?: { code?: string } };
    return { status: res.statusCode, code: body.error?.code };
  }

  /** Renews the session with its refresh token. */
  async function renew() {
    const res = await app.inject({
      method: "POST",
      url: "/admin/auth/refresh",
      payload: { refreshToken: session.refreshToken, csrfToken: session.csrfToken },
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  /** Signs claims as the application would, changed as the case says. */
  function sign(claims: Claims, algorithm: Algorithm = "HS256"): string {
    const { issuer, audience, accessTokenSecret } = adminAuthConfig.jwt;
    const key = algorithm === "none" ? "" : accessTokenSecret;
    return jwt.sign(claims, key, { algorithm, issuer, audience });
  }

  /** The claims of the token the sign-in issued, without the two its signer writes again. */
  function issuedClaims(): Claims {
    const { iss: _iss, aud: _aud, ...claims } = jwt.decode(session.accessToken) as Claims;
    return claims;
  }

  it("refuses the access token after its session signs out", async () => {
    const live = await request(session.accessToken);
    await app.inject({
      method: "POST",
      url: "/admin/auth/logout",
      payload: { refreshToken: session.refreshToken },
    });
    const signedOut = await request(session.accessToken);

    assert.deepEqual(live, { status: 200, code: undefined });
    assert.deepEqual(signedOut, { status: 401, code: "SESSION_REVOKED" });
  });

  it("refuses the access token after its administrator is deactivated through the route", async () => {
    const actor = await administrators.create("SUPER_ADMIN");
    const acting = await administrators.signIn(app, actor);
    const deactivated = await app.inject({
      method: "POST",
      url: `/admin/users/${administrator.id}/deactivate`,
      headers: {
        authorization: `Bearer ${acting.accessToken}`,
        "x-csrf-token": acting.csrfToken,
      },
    });

    assert.equal(deactivated.statusCode, 200);
    assert.deepEqual(await request(session.accessToken), { status: 401, code: "SESSION_REVOKED" });
  });

  it("refuses the access token and the renewal of an inactive administrator whose session is open", async () => {
    await prisma.adminUser.update({ where: { id: administrator.id }, data: { isActive: false } });

    assert.deepEqual(await request(session.accessToken), { status: 401, code: "ACCOUNT_INACTIVE" });
    assert.deepEqual(await renew(), {
      status: 403,
      body: { ok: false, error: "ACCOUNT_INACTIVE" },
    });
  });

  it("refuses the access token after the role changes, and the renewed one carries the new role", async () => {
    const support = await prisma.role.upsert({
      where: { name: "SUPPORT" },
      update: {},
      create: { name: "SUPPORT" },
    });
    await prisma.adminUser.update({
      where: { id: administrator.id },
      data: { roleId: support.id },
    });

    const refused = await request(session.accessToken);
    const renewed = await renew();

    assert.deepEqual(refused, { status: 401, code: "TOKEN_EXPIRED" });
    assert.equal(renewed.status, 200);
    const { accessToken } = (renewed.body.data as { tokens: AdministratorSession }).tokens;
    assert.equal((jwt.decode(accessToken) as Claims).role, "SUPPORT");
    assert.deepEqual(await request(accessToken), { status: 200, code: undefined });
  });

  it("refuses a token that names another administrator's session", async () => {
    const other = await administrators.create("ADMIN");
    const token = sign({ ...issuedClaims(), sub: other.id });

    assert.deepEqual(await request(token), { status: 401, code: "SESSION_REVOKED" });
  });

  it("refuses every token that is not an access token the application issued", async () => {
    const claims = issuedClaims();
    const { sid: _sid, ...withoutSession } = claims;
    const memberToken = signCustomerAccessToken({
      sub: administrator.id,
      sid: String(claims.sid),
      accountId: "account",
      roleId: "role",
      roleName: "OWNER",
      permissions: [],
    } as Parameters<typeof signCustomerAccessToken>[0]);

    const refused = {
      withoutSession: await request(sign(withoutSession)),
      anotherAlgorithm: await request(sign(claims, "HS512")),
      unsigned: await request(sign(claims, "none")),
      refreshToken: await request(session.refreshToken),
      memberToken: await request(memberToken),
    };

    const invalid = { status: 401, code: "INVALID_TOKEN" };
    assert.deepEqual(refused, {
      withoutSession: invalid,
      anotherAlgorithm: invalid,
      unsigned: invalid,
      refreshToken: invalid,
      memberToken: invalid,
    });
  });

  it("asks the database one statement per request", async () => {
    // The package that builds the application's client is the one that resolves the driver.
    const fromPrismaPackage = createRequire(import.meta.resolve("@infra/prisma"));
    const { PrismaPg } = fromPrismaPackage("@prisma/adapter-pg") as {
      PrismaPg: new (options: { connectionString: string }) => unknown;
    };
    const Client = prisma.constructor as new (options: Record<string, unknown>) => PrismaClient;
    const counting = new Client({
      adapter: new PrismaPg({ connectionString: resolveSeedDatabaseUrl() }),
      log: [{ emit: "event", level: "query" }],
    });
    const statements: string[] = [];
    (
      counting as unknown as {
        $on(event: "query", listener: (event: { query: string }) => void): void;
      }
    ).$on("query", ({ query }) => statements.push(query));
    const { sid, sub, role } = issuedClaims();

    const state = await new PrismaAdminSessionStateAdapter(counting).read({
      sessionId: String(sid),
      subjectId: String(sub),
      role: String(role),
    });
    await counting.$disconnect();

    assert.deepEqual(state, { ok: true, value: SESSION_STATE.LIVE });
    assert.equal(statements.length, 1, statements.join("\n"));
  });
});
