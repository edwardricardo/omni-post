/**
 * @file administratorRouteCoverage.integration.test.ts
 * @description Every route the built application registers, against the IP allowlist. Each one is
 *              refused to an administrator from an address outside the list, or answers another
 *              kind of principal through that principal's own guard, or is listed here as public
 *              with the reason. A route that is none of the three turns this suite red, so an
 *              administrator's route cannot be born without the check. The routes are read from
 *              the application as it registers them, never from a list of paths. Requires Postgres
 *              and Redis up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import diagnosticsChannel from "node:diagnostics_channel";
import type { FastifyInstance, RouteOptions } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { requireClientAuth } from "../../../src/auth/customerAuthMiddleware.js";
import { createApp } from "../../../src/index.js";
import {
  makeAdministratorFixtures,
  type AdministratorSession,
} from "../helpers/administratorFixtures.js";
import { makeIpAllowlistFixture } from "../helpers/ipAllowlistFixture.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const LOOPBACK = "127.0.0.1";
const ELSEWHERE = "203.0.113.9";

const PROBE = "it says whether the process serves, and names no tenant and no administrator";
const SIGNED_BY_GATEWAY = "the payment gateway calls it, and its signature is what is checked";
const MEMBER_SIGN_IN = "a Member signs in, registers or recovers access here, and no administrator";
const OPEN_READ = "it reads what the product shows to anyone";

/** Each route an administrator's address does not decide, and why. */
const PUBLIC_ROUTES: Readonly<Record<string, string>> = {
  "GET /health": PROBE,
  "GET /health/detailed": PROBE,
  "GET /health/live": PROBE,
  "GET /health/ready": PROBE,
  "GET /health/dependency/:name": PROBE,
  "GET /metrics": PROBE,
  "POST /webhooks/stripe": SIGNED_BY_GATEWAY,
  "POST /webhooks/paddle": SIGNED_BY_GATEWAY,
  "POST /admin/auth/logout": "it only ends a session, so an administrator can always leave one",
  "GET /billing/plans": OPEN_READ,
  "GET /settings/public": OPEN_READ,
  "GET /announcements/active": OPEN_READ,
  "GET /reports/schema": OPEN_READ,
  "GET /providers": OPEN_READ,
  "GET /r/:shortCode": "a visitor follows a short link",
  "POST /compliance/dsar": "a data subject, who may have no account, files a request",
  "GET /auth/callback/:provider": "a social network returns the browser here",
  "GET /customer/auth/oidc/:accountId/login": MEMBER_SIGN_IN,
  "GET /customer/auth/oidc/:accountId/callback": MEMBER_SIGN_IN,
  "POST /customer/auth/register": MEMBER_SIGN_IN,
  "POST /customer/auth/login": MEMBER_SIGN_IN,
  "POST /customer/auth/login/mfa": MEMBER_SIGN_IN,
  "POST /customer/auth/logout": MEMBER_SIGN_IN,
  "POST /customer/auth/refresh": MEMBER_SIGN_IN,
  "POST /customer/auth/request-password-reset": MEMBER_SIGN_IN,
  "POST /customer/auth/reset-password": MEMBER_SIGN_IN,
};

/** The hooks a route declares itself, whatever phase they run in. */
function hooksOf(route: RouteOptions): readonly unknown[] {
  return [route.onRequest, route.preValidation, route.preHandler].flat();
}

/**
 * Whether a guard of another kind of principal answers the route: a Member's, or an integration's
 * key, whose hook its module does not export and is known by its name.
 */
function servesAnotherPrincipal(route: RouteOptions): boolean {
  return hooksOf(route).some(
    (hook) =>
      hook === requireClientAuth ||
      (typeof hook === "function" && hook.name === "integrationAuthResolve")
  );
}

describe("Every registered route and the administrators' IP allowlist (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const administrators = makeAdministratorFixtures(prisma);
  const allowlist = makeIpAllowlistFixture(prisma);
  /** Each route once, by its method and pattern; the HEAD a GET declares is that GET. */
  const routes = new Map<string, RouteOptions>();
  let app: FastifyInstance;
  let session: AdministratorSession;

  /** Reads the routes of an application from its first one on, whoever builds it. */
  const collectRoutes = (message: unknown): void => {
    (message as { fastify: FastifyInstance }).fastify.addHook("onRoute", (route) => {
      for (const method of [route.method].flat()) {
        if (method !== "HEAD") routes.set(`${method} ${route.url}`, route);
      }
    });
  };

  before(async () => {
    diagnosticsChannel.subscribe("fastify.initialization", collectRoutes);
    app = await createApp();
    await app.ready();
    diagnosticsChannel.unsubscribe("fastify.initialization", collectRoutes);
    session = await administrators.signIn(app, await administrators.create("SUPER_ADMIN"));
    await allowlist.write({ ipAllowlistEnabled: true, ipAllowlist: [LOOPBACK] });
  });

  after(async () => {
    await allowlist.restore();
    await app?.close();
    await administrators.remove();
    await prisma.$disconnect();
  });

  /** What an administrator with a live session is answered from outside the list. */
  async function answerFromOutside(name: string): Promise<string> {
    const [method = "", pattern = ""] = name.split(" ");
    const res = await app.inject({
      method: method as "GET",
      url: pattern.replace(/:\w+/g, "any").replaceAll("*", "any"),
      remoteAddress: ELSEWHERE,
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "x-csrf-token": session.csrfToken,
        ...(method !== "GET" && { "content-type": "application/json" }),
      },
      ...(method !== "GET" && { payload: "{}" }),
    });
    return `${res.statusCode} ${/"code":"(\w+)"/.exec(res.body)?.[1] ?? ""}`.trim();
  }

  it("refuses from outside every route that is neither another principal's nor listed as public", async () => {
    const administratorsOwn = [...routes].filter(
      ([name, route]) => !(name in PUBLIC_ROUTES) && !servesAnotherPrincipal(route)
    );

    const unchecked: Record<string, string> = {};
    for (const [name] of administratorsOwn) {
      const answer = await answerFromOutside(name);
      if (answer !== "403 IP_NOT_ALLOWED") unchecked[name] = answer;
    }

    assert.deepEqual(unchecked, {});
    assert.ok(
      administratorsOwn.length > 100,
      `the application registers more administrators' routes than ${administratorsOwn.length}`
    );
  });

  it("lists as public only routes the application registers and no guard answers", () => {
    const wrong = Object.keys(PUBLIC_ROUTES).filter((name) => {
      const route = routes.get(name);
      return route === undefined || servesAnotherPrincipal(route);
    });

    assert.deepEqual(wrong, []);
  });
});
