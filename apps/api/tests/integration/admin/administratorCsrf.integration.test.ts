/**
 * @file administratorCsrf.integration.test.ts
 * @description The CSRF token of an administrator's request against the running application and a
 *              real database: a request that changes state carries the token of the very session
 *              its access token names, on every route behind an administrator's guard; the token of another open session of the same administrator is
 *              refused, a read needs none, and neither does a Member. Requires Postgres and Redis
 *              up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { signCustomerAccessToken } from "../../../src/auth/customerJwt.js";
import { createApp } from "../../../src/index.js";
import {
  makeAdministratorFixtures,
  type AdministratorFixture,
  type AdministratorSession,
} from "../helpers/administratorFixtures.js";
import { makeMemberFixtures } from "../helpers/memberFixtures.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const MISSING = [403, { code: "CSRF_MISSING", message: "CSRF token required" }];
const INVALID = [403, { code: "CSRF_INVALID", message: "Invalid CSRF token" }];

/** Routes that change state, which an id that names nothing leaves without effect. */
const WRITES = [
  ["POST", (id: string) => `/admin/users/${id}/deactivate`],
  ["POST", (id: string) => `/%61dmin/users/${id}/deactivate`],
  ["PUT", (id: string) => `/admin/users/${id}`],
  ["PUT", (id: string) => `/admin/announcements/${id}`],
  ["DELETE", (id: string) => `/admin/announcements/${id}`],
  ["POST", (id: string) => `/sagas/${id}/compensate`],
  ["POST", (id: string) => `/accounts/${id}/restore`],
] as const;

describe("The CSRF token of an administrator's request (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const administrators = makeAdministratorFixtures(prisma);
  const members = makeMemberFixtures(prisma);
  let app: FastifyInstance;
  let administrator: AdministratorFixture;
  let session: AdministratorSession;
  let accountId: string | undefined;

  before(async () => {
    app = await createApp();
    await app.ready();
  });

  beforeEach(async () => {
    administrator = await administrators.create("SUPER_ADMIN");
    session = await administrators.signIn(app, administrator);
  });

  after(async () => {
    await app?.close();
    await administrators.remove();
    await members.remove();
    if (accountId !== undefined) await prisma.account.deleteMany({ where: { id: accountId } });
    await prisma.$disconnect();
  });

  /** One request with an access token and, when given, a CSRF token. */
  async function send(
    method: (typeof WRITES)[number][0] | "GET",
    url: string,
    accessToken: string,
    csrfToken?: string
  ): Promise<[number, unknown]> {
    const res = await app.inject({
      method,
      url,
      headers: {
        authorization: `Bearer ${accessToken}`,
        ...(csrfToken !== undefined && { "x-csrf-token": csrfToken }),
      },
      ...(method !== "GET" && { payload: {} }),
    });
    return [res.statusCode, (res.json() as { error?: unknown }).error];
  }

  for (const [method, urlOf] of WRITES) {
    it(`asks ${method} ${urlOf(":id")} for the token of the session`, async () => {
      const url = urlOf(randomUUID());

      const missing = await send(method, url, session.accessToken);
      const wrong = await send(method, url, session.accessToken, randomUUID());
      const [accepted] = await send(method, url, session.accessToken, session.csrfToken);

      assert.deepEqual(missing, MISSING);
      assert.deepEqual(wrong, INVALID);
      assert.ok(accepted !== 403 && accepted !== 401, `the route itself answers, not ${accepted}`);
    });
  }

  it("refuses the token of another open session of the same administrator, whichever is newer", async () => {
    const newer = await administrators.signIn(app, administrator);
    const url = `/admin/users/${randomUUID()}/deactivate`;

    const olderWithNewerToken = await send("POST", url, session.accessToken, newer.csrfToken);
    const newerWithOlderToken = await send("POST", url, newer.accessToken, session.csrfToken);
    const [olderWithItsOwn] = await send("POST", url, session.accessToken, session.csrfToken);

    assert.deepEqual(olderWithNewerToken, INVALID);
    assert.deepEqual(newerWithOlderToken, INVALID);
    assert.equal(olderWithItsOwn, 404);
  });

  for (const [what, headerOf, refusal] of [
    ["sent twice", (token: string) => [token, token], ["CSRF_MISSING", "CSRF_INVALID"]],
    ["padded", (token: string) => ` ${token} `, ["CSRF_INVALID"]],
    ["in upper case", (token: string) => token.toUpperCase(), ["CSRF_INVALID"]],
  ] as const) {
    it(`refuses the session's own token ${what}`, async () => {
      const res = await app.inject({
        method: "POST",
        url: `/admin/users/${randomUUID()}/deactivate`,
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          "x-csrf-token": headerOf(session.csrfToken) as string,
        },
        payload: {},
      });

      assert.equal(res.statusCode, 403);
      const { code } = (res.json() as { error: { code: string } }).error;
      assert.ok((refusal as readonly string[]).includes(code), code);
    });
  }

  it("serves a read with no token", async () => {
    assert.deepEqual(await send("GET", "/admin/auth/me", session.accessToken), [200, undefined]);
  });

  it("asks a Member for none on a route the two kinds share", async () => {
    const account = await prisma.account.create({
      data: { name: "Csrf Fixture", email: `csrf-${randomUUID()}@test.invalid` },
      select: { id: true },
    });
    accountId = account.id;
    await members.create(account.id);
    const accessToken = signCustomerAccessToken({
      ...members.claimsFor(account.id),
      permissions: ["account:delete", "account:manage"],
    });

    const [status] = await send("POST", `/accounts/${account.id}/restore`, accessToken);

    assert.ok(status !== 401 && status !== 403, `the route itself answers, not ${status}`);
  });
});
