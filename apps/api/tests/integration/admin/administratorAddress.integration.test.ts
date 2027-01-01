/**
 * @file administratorAddress.integration.test.ts
 * @description The IP allowlist against the running application and a real database: while it is
 *              on, everything of an administrator is refused from an address outside it, the
 *              sign-in and every route that renews or changes a credential included; the sign-out alone stays open, and a
 *              Member is never asked. The addresses are the socket peers of the injected requests,
 *              which is what the resolver reads in this environment. Requires Postgres and Redis
 *              up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { text } from "node:stream/consumers";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { AdministratorAddressPolicy } from "@core/compliance/AdministratorAddressPolicy.js";
import { err } from "@shared/types";
import { createApp } from "../../../src/index.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { IpaddrAddressRanges } from "../../../src/security/IpaddrAddressRanges.js";
import {
  makeAdministratorFixtures,
  type AdministratorFixture,
  type AdministratorSession,
} from "../helpers/administratorFixtures.js";
import { makeIpAllowlistFixture } from "../helpers/ipAllowlistFixture.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

/** Where the injected requests of every other suite come from: the list always covers it. */
const LOOPBACK = "127.0.0.1";
const OFFICE_RANGE = "192.0.2.0/24";
const OFFICE = "192.0.2.40";
const ELSEWHERE = "203.0.113.9";
const LIST = { ipAllowlistEnabled: true, ipAllowlist: [LOOPBACK, OFFICE_RANGE] };

const NOT_ALLOWED = {
  status: 403,
  body: {
    ok: false,
    error: { code: "IP_NOT_ALLOWED", message: "Access denied: IP not in allowlist" },
  },
};

describe("The address of an administrator's request (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const administrators = makeAdministratorFixtures(prisma);
  const allowlist = makeIpAllowlistFixture(prisma);
  let app: FastifyInstance;
  let administrator: AdministratorFixture;
  let session: AdministratorSession;

  before(async () => {
    app = await createApp();
    await app.ready();
    await allowlist.write(LIST);
  });

  beforeEach(async () => {
    administrator = await administrators.create("SUPER_ADMIN");
    session = await administrators.signIn(app, administrator);
  });

  after(async () => {
    await allowlist.restore();
    await app?.close();
    await administrators.remove();
    await prisma.$disconnect();
  });

  /** One request with the administrator's access token, from an address. */
  async function send(method: "GET" | "POST" | "PUT" | "DELETE", url: string, from: string) {
    const res = await app.inject({
      method,
      url,
      remoteAddress: from,
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "x-csrf-token": session.csrfToken,
      },
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  /** One request with nothing but its body, from an address. */
  async function post(url: string, payload: Record<string, unknown>, from: string) {
    const res = await app.inject({ method: "POST", url, payload, remoteAddress: from });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  for (const url of ["/admin/auth/me", "/auth/permissions", "/sagas/health"] as const) {
    it(`refuses GET ${url} from an address outside the list`, async () => {
      assert.deepEqual(await send("GET", url, ELSEWHERE), NOT_ALLOWED);
    });
  }

  describe("over a connection, which sends the path as it is written", () => {
    let port: number;

    before(async () => {
      await app.listen({ host: LOOPBACK, port: 0 });
      port = (app.server.address() as AddressInfo).port;
    });

    for (const [path, refusal] of [
      ["/%61dmin/auth/me", "403 IP_NOT_ALLOWED"],
      ["/admin/auth/%6De", "403 IP_NOT_ALLOWED"],
      ["/admin/auth/me/", "404 ROUTE_NOT_FOUND"],
      ["//admin/auth/me", "404 ROUTE_NOT_FOUND"],
      ["/ADMIN/auth/me", "404 ROUTE_NOT_FOUND"],
      ["/admin%2Fauth/me", "404 ROUTE_NOT_FOUND"],
      ["/admin/auth/me;a=b", "404 ROUTE_NOT_FOUND"],
      ["/admin/./auth/me", "404 ROUTE_NOT_FOUND"],
      ["/x/../admin/auth/me", "404 ROUTE_NOT_FOUND"],
    ] as const) {
      it(`refuses GET ${path} from an address outside the list`, async () => {
        await allowlist.write({ ipAllowlistEnabled: true, ipAllowlist: [OFFICE_RANGE] });
        try {
          assert.equal(await answerTo(path), refusal);
        } finally {
          await allowlist.write(LIST);
        }
      });
    }

    /** What the API answers to the path, sent with a live session from the loopback address. */
    async function answerTo(path: string): Promise<string> {
      const request = http.get({
        host: LOOPBACK,
        port,
        path,
        headers: { authorization: `Bearer ${session.accessToken}` },
      });
      const [response] = (await once(request, "response")) as [http.IncomingMessage];
      const body = await text(response);
      return `${response.statusCode} ${/"code":"(\w+)"/.exec(body)?.[1] ?? ""}`.trim();
    }
  });

  for (const [what, from] of [
    ["an address inside a range of the list", OFFICE],
    ["the IPv4-mapped spelling of an address inside a range", `::ffff:${OFFICE}`],
    ["an address the list names", LOOPBACK],
  ] as const) {
    it(`admits ${what}`, async () => {
      const { status } = await send("GET", "/auth/permissions", from);

      assert.equal(status, 200);
    });
  }

  it("refuses the IPv4-mapped spelling of an address outside the list", async () => {
    assert.deepEqual(await send("GET", "/admin/auth/me", `::ffff:${ELSEWHERE}`), NOT_ALLOWED);
  });

  it("reads the address of the connection, and not the one a forwarding header claims", async () => {
    const claim = async (from: string, claimed: string) => {
      const res = await app.inject({
        method: "GET",
        url: "/admin/auth/me",
        remoteAddress: from,
        headers: {
          authorization: `Bearer ${session.accessToken}`,
          "x-forwarded-for": `${claimed}, 10.0.0.1`,
          "x-real-ip": claimed,
        },
      });
      return res.statusCode;
    };

    assert.equal(await claim(ELSEWHERE, OFFICE), 403);
    assert.equal(await claim(OFFICE, ELSEWHERE), 200);
  });

  it("refuses an administrator on a route that also serves Members", async () => {
    const url = `/accounts/${randomUUID()}/restore`;

    assert.deepEqual(await send("POST", url, ELSEWHERE), NOT_ALLOWED);
    assert.equal((await send("POST", url, OFFICE)).status, 404);
  });

  it("never asks the address of a request with no administrator", async () => {
    const anonymous = await app.inject({
      method: "GET",
      url: "/admin/auth/me",
      remoteAddress: ELSEWHERE,
    });
    const plans = await app.inject({
      method: "GET",
      url: "/billing/plans",
      remoteAddress: ELSEWHERE,
    });

    assert.deepEqual(
      [anonymous.statusCode, anonymous.json<{ error: { code: string } }>().error.code],
      [401, "INVALID_TOKEN"]
    );
    assert.equal(plans.statusCode, 200);
  });

  it("refuses the sign-in from outside with the right credentials, and opens no session", async () => {
    const sessionsBefore = await prisma.adminSession.count({ where: { userId: administrator.id } });

    const refused = await post(
      "/admin/auth/login",
      { email: administrator.email, password: administrators.password },
      ELSEWHERE
    );

    assert.deepEqual(refused, NOT_ALLOWED);
    assert.equal(
      await prisma.adminSession.count({ where: { userId: administrator.id } }),
      sessionsBefore
    );
  });

  it("refuses the renewal from outside, and the same renewal from inside is served", async () => {
    const renewal = { refreshToken: session.refreshToken, csrfToken: session.csrfToken };

    assert.deepEqual(await post("/admin/auth/refresh", renewal, ELSEWHERE), NOT_ALLOWED);
    assert.equal((await post("/admin/auth/refresh", renewal, OFFICE)).status, 200);
  });

  it("refuses the required password change and both steps of a reset from outside, and changes nothing", async () => {
    const resetToken = randomUUID();
    await prisma.adminUser.update({
      where: { id: administrator.id },
      data: {
        mustChangePassword: true,
        passwordResetToken: resetToken,
        passwordResetExpires: new Date(Date.now() + 60_000),
      },
    });
    const stored = () =>
      prisma.adminUser.findUniqueOrThrow({
        where: { id: administrator.id },
        select: { passwordHash: true, passwordResetToken: true, mustChangePassword: true },
      });
    const before = await stored();
    const newPassword = "Another-Fixture-Pw-4k!";

    const refused = [
      await post(
        "/admin/auth/password/change-required",
        {
          email: administrator.email,
          currentPassword: administrators.password,
          newPassword,
        },
        ELSEWHERE
      ),
      await post("/admin/auth/password/reset", { email: administrator.email }, ELSEWHERE),
      await post(
        "/admin/auth/password/reset/confirm",
        { token: resetToken, newPassword },
        ELSEWHERE
      ),
    ];

    assert.deepEqual(refused, [NOT_ALLOWED, NOT_ALLOWED, NOT_ALLOWED]);
    assert.deepEqual(await stored(), before);
  });

  it("serves the sign-out from outside, and the session is ended", async () => {
    const signedOut = await post(
      "/admin/auth/logout",
      { refreshToken: session.refreshToken },
      ELSEWHERE
    );

    assert.equal(signedOut.status, 200);
    assert.equal(
      await prisma.adminSession.count({ where: { userId: administrator.id, isActive: true } }),
      0
    );
  });

  it("answers 503 to every one of them while the settings cannot be read", async () => {
    const container = app.container;
    assert.ok(container);
    const policy = container.resolve<AdministratorAddressPolicy>(TOKENS.AdministratorAddressPolicy);
    container.registerInstance(
      TOKENS.AdministratorAddressPolicy,
      new AdministratorAddressPolicy(
        { readAllowlist: async () => err("DATABASE_ERROR") },
        new IpaddrAddressRanges()
      )
    );
    try {
      const guarded = await send("GET", "/admin/auth/me", OFFICE);
      const signIn = await post(
        "/admin/auth/login",
        { email: administrator.email, password: administrators.password },
        OFFICE
      );

      assert.deepEqual([guarded.status, guarded.body.code], [503, "TRANSIENT_FAILURE"]);
      assert.deepEqual([signIn.status, signIn.body.code], [503, "TRANSIENT_FAILURE"]);
    } finally {
      container.registerInstance(TOKENS.AdministratorAddressPolicy, policy);
    }
  });
});
