/**
 * @file teamActorFromSession.integration.test.ts
 * @description Real-database proof that PATCH /team/:id/role and DELETE /team/:id act in the name
 *   of the Member of the session. The Members of one Organization sign in through the live
 *   customer sign-in, and what a request's body says about the acting Member changes neither the
 *   answer nor the row.
 *
 *   All the Members belong to one Organization on purpose: the tenant guard already hides a
 *   Member of another, so a setup with two Organizations passes even when the actor comes from
 *   the body.
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { createSeedPrismaClient } from "../helpers/seedPrismaClient.js";
import { createApp } from "../../../src/index.js";
import { hashPassword } from "../../../src/auth/passwordHashing.js";

const TAG = `team-actor-${Date.now()}`;
const PASSWORD = "Correct-Horse-Battery-9!";
const ROLE_LEVELS = { OWNER: 100, MEMBER: 20, VIEWER: 10 } as const;

type RoleName = keyof typeof ROLE_LEVELS;

interface Answer {
  readonly status: number;
  readonly body: string;
}

describe("the acting Member of a team change is the session's", () => {
  let app: FastifyInstance;
  let prisma: PrismaClient;
  let accountId: string;
  let ownerId: string;
  let viewerId: string;
  let ownerBearer: string;
  let viewerBearer: string;
  const createdRoleIds: string[] = [];

  async function roleIdOf(name: RoleName): Promise<string> {
    const existing = await prisma.customerRole.findUnique({ where: { name } });
    if (existing) return existing.id;
    const created = await prisma.customerRole.create({
      data: { name, description: `${TAG} ${name}`, level: ROLE_LEVELS[name] },
    });
    createdRoleIds.push(created.id);
    return created.id;
  }

  async function seedMember(role: RoleName, label: string): Promise<string> {
    const member = await prisma.customerUser.create({
      data: {
        accountId,
        email: `${TAG}-${label}@example.test`,
        passwordHash: await hashPassword(PASSWORD),
        firstName: label,
        lastName: "Member",
        roleId: await roleIdOf(role),
      },
    });
    return member.id;
  }

  async function signIn(label: string): Promise<string> {
    const res = await app.inject({
      method: "POST",
      url: "/auth/customer/login",
      payload: { email: `${TAG}-${label}@example.test`, password: PASSWORD },
    });
    assert.equal(res.statusCode, 200, `${label} must sign in, got ${res.body}`);
    const body = res.json() as { data: { accessToken: string } };
    return `Bearer ${body.data.accessToken}`;
  }

  async function changeRole(
    bearer: string,
    memberId: string,
    body: Record<string, unknown>
  ): Promise<Answer> {
    const res = await app.inject({
      method: "PATCH",
      url: `/team/${memberId}/role`,
      headers: { authorization: bearer },
      payload: body,
    });
    return { status: res.statusCode, body: res.body };
  }

  async function remove(
    bearer: string,
    memberId: string,
    body?: Record<string, unknown>
  ): Promise<Answer> {
    const res = await app.inject({
      method: "DELETE",
      url: `/team/${memberId}`,
      headers: { authorization: bearer },
      ...(body !== undefined && { payload: body }),
    });
    return { status: res.statusCode, body: res.body };
  }

  async function readMember(id: string): Promise<{ role: string | undefined; isActive: boolean }> {
    const row = await prisma.customerUser.findUniqueOrThrow({
      where: { id },
      include: { customerRole: true },
    });
    return { role: row.customerRole?.name, isActive: row.isActive };
  }

  before(async () => {
    prisma = createSeedPrismaClient();
    const account = await prisma.account.create({
      data: { email: `${TAG}@example.test`, name: TAG },
    });
    accountId = account.id;
    ownerId = await seedMember("OWNER", "owner");
    viewerId = await seedMember("VIEWER", "viewer");

    app = await createApp();
    await app.ready();
    ownerBearer = await signIn("owner");
    viewerBearer = await signIn("viewer");
  });

  after(async () => {
    await app?.close();
    if (prisma) {
      await prisma.auditLog.deleteMany({ where: { accountId } }).catch(() => undefined);
      await prisma.customerUser
        .deleteMany({ where: { email: { startsWith: TAG } } })
        .catch(() => undefined);
      await prisma.account.deleteMany({ where: { name: TAG } }).catch(() => undefined);
      await prisma.customerRole
        .deleteMany({ where: { id: { in: createdRoleIds } } })
        .catch(() => undefined);
      await prisma.$disconnect();
    }
  });

  it("answers 403 and keeps the role when a VIEWER raises itself in the name of the Owner", async () => {
    const answer = await changeRole(viewerBearer, viewerId, {
      newRole: "MEMBER",
      changerMemberId: ownerId,
    });

    assert.equal(answer.status, 403, answer.body);
    assert.equal((await readMember(viewerId)).role, "VIEWER");
  });

  it("answers 403 and keeps the Owner active when a VIEWER removes it in the Owner's own name", async () => {
    const answer = await remove(viewerBearer, ownerId, { changerMemberId: ownerId });

    assert.equal(answer.status, 403, answer.body);
    assert.equal((await readMember(ownerId)).isActive, true);
  });

  it("answers 403 and keeps the Member active when a VIEWER removes it in the Owner's name", async () => {
    // No rule but the level protects this Member: the entity refuses every removal of an Owner.
    const targetId = await seedMember("MEMBER", "outranking-target");

    const answer = await remove(viewerBearer, targetId, { changerMemberId: ownerId });

    assert.equal(answer.status, 403, answer.body);
    assert.equal((await readMember(targetId)).isActive, true);
  });

  it("changes the role when the Owner asks for it", async () => {
    const targetId = await seedMember("MEMBER", "role-target");

    const answer = await changeRole(ownerBearer, targetId, { newRole: "VIEWER" });

    assert.equal(answer.status, 200, answer.body);
    assert.equal((await readMember(targetId)).role, "VIEWER");
  });

  it("deactivates the Member when the Owner removes it", async () => {
    const targetId = await seedMember("MEMBER", "removal-target");

    const answer = await remove(ownerBearer, targetId);

    assert.equal(answer.status, 200, answer.body);
    assert.equal((await readMember(targetId)).isActive, false);
  });

  it("answers a refused role change the same with another Member's id in the body as with none", async () => {
    const absent = await changeRole(viewerBearer, viewerId, { newRole: "MEMBER" });

    const named = await changeRole(viewerBearer, viewerId, {
      newRole: "MEMBER",
      changerMemberId: ownerId,
    });

    assert.equal(absent.status, 403, absent.body);
    assert.deepEqual(named, absent);
  });

  it("answers a removal the same with another Member's id in the body as with none", async () => {
    const targetId = await seedMember("MEMBER", "same-answer-target");
    const absent = await remove(ownerBearer, targetId);

    const named = await remove(ownerBearer, targetId, { changerMemberId: viewerId });

    assert.equal(absent.status, 200, absent.body);
    assert.deepEqual(named, absent);
  });
});
