/**
 * @file customerSessionState.integration.test.ts
 * @description A Member's access token against the running application, a real database and a real
 *              Redis: the token the live sign-in issued is refused on its next request once its
 *              session is signed out, its Member removed or its role changed, though it has not
 *              expired; a sign-out ends the tokens issued before a renewal too; a token that names
 *              no session, or an Organization its Member does not belong to, is refused; and a
 *              store that does not answer admits nothing. Requires Postgres and Redis up
 *              (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import jwt from "jsonwebtoken";
import type { PrismaClient } from "@infra/prisma";
import type { SessionRevocationPort } from "@ports/core";
import { COMMON_ERRORS, RegisteredError, err } from "@shared/types";
import { hashPassword } from "../../../src/auth/passwordHashing.js";
import { env } from "../../../src/config/env.js";
import { createApp } from "../../../src/index.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import {
  makeMemberFixtures,
  type MemberFixture,
  type MemberRoleName,
} from "../helpers/memberFixtures.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const TAG = `member-session-${Date.now()}`;
const PASSWORD = "Fixture-Member-Pw-8r!";

/** The claims of an access token, as the application signs them. */
type Claims = Record<string, unknown>;

/** The tokens of one session, as the sign-in and the renewal answer them. */
interface Tokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

describe("The state of a Member's session on every request (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const members = makeMemberFixtures(prisma);
  const accountIds: string[] = [];
  let app: FastifyInstance;
  let passwordHash: string;
  let requests = 0;
  let accountId: string;
  let member: MemberFixture;
  let session: Tokens;

  before(async () => {
    passwordHash = await hashPassword(PASSWORD);
    app = await createApp();
    await app.ready();
  });

  // An Organization and a Member per case: every case ends the session, the Member or its role.
  beforeEach(async () => {
    accountId = await seedOrganization();
    member = await seedMember(accountId, "MEMBER");
    session = await signIn(member);
  });

  after(async () => {
    await app?.close();
    await prisma.auditLog.deleteMany({ where: { accountId: { in: accountIds } } });
    await members.remove();
    await prisma.account.deleteMany({ where: { id: { in: accountIds } } });
    await prisma.$disconnect();
  });

  async function seedOrganization(): Promise<string> {
    const name = `${TAG}-${randomUUID()}`;
    const { id } = await prisma.account.create({ data: { name, email: `${name}@test.invalid` } });
    accountIds.push(id);
    return id;
  }

  const seedMember = (organizationId: string, roleName: MemberRoleName): Promise<MemberFixture> =>
    members.create(organizationId, { roleName, passwordHash });

  /** Sends one request, each from an address of its own so that no case spends another's rate limit. */
  async function send(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    { accessToken, payload }: { accessToken?: string; payload?: Record<string, unknown> } = {}
  ) {
    requests += 1;
    const res = await app.inject({
      method,
      url,
      remoteAddress: `198.51.100.${requests}`,
      ...(payload !== undefined && { payload }),
      ...(accessToken !== undefined && { headers: { authorization: `Bearer ${accessToken}` } }),
    });
    return { status: res.statusCode, body: res.json() as { data?: unknown } };
  }

  async function signIn({ email }: MemberFixture): Promise<Tokens> {
    const res = await send("POST", "/customer/auth/login", {
      payload: { email, password: PASSWORD },
    });
    assert.equal(res.status, 200, "the fixture Member must be able to sign in");
    return res.body.data as Tokens;
  }

  /** The status a guarded route answers an access token with. */
  async function statusOf(accessToken: string): Promise<number> {
    return (await send("GET", "/customer/auth/me", { accessToken })).status;
  }

  const renew = ({ refreshToken }: Tokens) =>
    send("POST", "/customer/auth/refresh", { payload: { refreshToken } });

  const signOut = ({ accessToken, refreshToken }: Tokens) =>
    send("POST", "/customer/auth/logout", { accessToken, payload: { refreshToken } });

  /** The claims of an issued token, without the two its signer writes again. */
  function claimsOf(accessToken: string): Claims {
    const { iss: _iss, aud: _aud, ...claims } = jwt.decode(accessToken) as Claims;
    return claims;
  }

  /** Signs claims as the application would. */
  function sign(claims: Claims): string {
    return jwt.sign(claims, env.CUSTOMER_JWT_SECRET, {
      algorithm: "HS256",
      issuer: "omnipost-customer",
      audience: "omnipost-customer-api",
    });
  }

  it("refuses the access token and the renewal after the session signs out", async () => {
    const live = await statusOf(session.accessToken);
    const signedOut = await signOut(session);

    assert.deepEqual([live, signedOut.status], [200, 200]);
    assert.equal(await statusOf(session.accessToken), 401);
    assert.equal((await renew(session)).status, 401);
  });

  it("ends with one sign-out the tokens issued before a renewal and after it", async () => {
    const renewed = await renew(session);
    assert.equal(renewed.status, 200);
    const current = renewed.body.data as Tokens;
    const live = [await statusOf(session.accessToken), await statusOf(current.accessToken)];

    await signOut(current);

    assert.deepEqual(live, [200, 200]);
    assert.equal(await statusOf(session.accessToken), 401);
    assert.equal(await statusOf(current.accessToken), 401);
    assert.equal((await renew(session)).status, 401);
    assert.equal((await renew(current)).status, 401);
  });

  it("closes the session with the refresh token alone, and nothing with a forged one", async () => {
    const claims = jwt.decode(session.refreshToken) as Claims;
    const forged = [
      jwt.sign(claims, randomUUID(), { algorithm: "HS256" }),
      jwt.sign(claims, env.CUSTOMER_JWT_SECRET, { algorithm: "HS512" }),
      jwt.sign(claims, null, { algorithm: "none" }),
    ];

    const refused: number[] = [];
    for (const refreshToken of forged) {
      refused.push(
        (await send("POST", "/customer/auth/logout", { payload: { refreshToken } })).status
      );
    }
    const stillLive = await statusOf(session.accessToken);
    const signedOut = await send("POST", "/customer/auth/logout", {
      payload: { refreshToken: session.refreshToken },
    });

    assert.deepEqual([refused, stillLive, signedOut.status], [[401, 401, 401], 200, 200]);
    assert.equal(await statusOf(session.accessToken), 401);
  });

  it("leaves another session of the same Member open when one signs out", async () => {
    const other = await signIn(member);

    await signOut(session);

    assert.equal(await statusOf(other.accessToken), 200);
  });

  it("refuses the access token and the renewal after the Owner removes the Member", async () => {
    const owner = await signIn(await seedMember(accountId, "OWNER"));

    const removed = await send("DELETE", `/team/${member.id}`, { accessToken: owner.accessToken });

    assert.equal(removed.status, 200);
    assert.equal(await statusOf(session.accessToken), 401);
    assert.equal((await renew(session)).status, 403);
  });

  it("refuses the access token after the role changes, and the renewed one carries the new role", async () => {
    const owner = await signIn(await seedMember(accountId, "OWNER"));

    const changed = await send("PATCH", `/team/${member.id}/role`, {
      accessToken: owner.accessToken,
      payload: { newRole: "VIEWER" },
    });
    const refused = await statusOf(session.accessToken);
    const renewed = await renew(session);

    assert.deepEqual([changed.status, refused, renewed.status], [200, 401, 200]);
    const { accessToken } = renewed.body.data as Tokens;
    assert.equal(claimsOf(accessToken).roleName, "VIEWER");
    assert.equal(await statusOf(accessToken), 200);
  });

  it("refuses a token that names an Organization its Member does not belong to", async () => {
    const claims = claimsOf(session.accessToken);
    const elsewhere = await seedOrganization();

    assert.equal(await statusOf(sign(claims)), 200);
    assert.equal(await statusOf(sign({ ...claims, accountId: elsewhere })), 401);
  });

  it("refuses a token that names no session", async () => {
    const { sid: _sid, ...withoutSession } = claimsOf(session.accessToken);

    assert.equal(await statusOf(sign(withoutSession)), 401);
  });

  it("answers 503 to a request and to a renewal while the store of closed sessions does not answer", async () => {
    const revocations = app.container!.resolve<SessionRevocationPort>(TOKENS.SessionRevocationPort);
    const silent = mock.method(revocations, "isRevoked", async () =>
      err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE))
    );

    const refused = await statusOf(session.accessToken);
    const renewed = await renew(session);
    silent.mock.restore();

    assert.deepEqual([refused, renewed.status], [503, 503]);
    assert.equal(await statusOf(session.accessToken), 200);
  });
});
