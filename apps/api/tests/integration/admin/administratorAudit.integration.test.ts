/**
 * @file administratorAudit.integration.test.ts
 * @description The administrators' write routes of the running application over a real database:
 *              creating, editing, deactivating and reactivating an administrator each leave one
 *              audit record that names who acted, a deactivation leaves no open session, and an
 *              audit record that cannot be written leaves no change. Requires Postgres and Redis
 *              up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import { createApp } from "../../../src/index.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import {
  makeAdministratorFixtures,
  type AdministratorFixture,
  type AdministratorSession,
} from "../helpers/administratorFixtures.js";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

describe("Administrators' management writes its audit record (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();
  const administrators = makeAdministratorFixtures(prisma);
  const createdThroughTheApi: string[] = [];
  let app: FastifyInstance;
  let actor: AdministratorFixture;
  let session: AdministratorSession;
  let target: AdministratorFixture;

  before(async () => {
    app = await createApp();
    await app.ready();
    actor = await administrators.create("SUPER_ADMIN");
    session = await administrators.signIn(app, actor);
  });

  // An administrator per case: a case reads every record written about its target.
  beforeEach(async () => {
    target = await administrators.create("ADMIN");
  });

  after(async () => {
    await app?.close();
    await administrators.remove(createdThroughTheApi);
    await prisma.$disconnect();
  });

  /** Sends one write as the acting administrator. */
  async function send(method: "POST" | "PUT", url: string, payload: Record<string, unknown> = {}) {
    const res = await app.inject({
      method,
      url,
      payload,
      headers: {
        authorization: `Bearer ${session.accessToken}`,
        "x-csrf-token": session.csrfToken,
      },
    });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }

  /** The audit records written about one administrator, oldest first. */
  function recordsAbout(administratorId: string) {
    return prisma.auditLog.findMany({
      where: { resource: "AdminUser", resourceId: administratorId },
      orderBy: { createdAt: "asc" },
      select: { action: true, actorType: true, userId: true, details: true },
    });
  }

  it("records who created an administrator, with no password in the record", async () => {
    const created = await send("POST", "/admin/users", {
      email: `created-${randomUUID()}@test.invalid`,
      name: "Created",
      role: "ADMIN",
    });

    assert.equal(created.status, 201);
    const data = created.body.data as { user: { id: string }; temporaryPassword: string };
    createdThroughTheApi.push(data.user.id);
    const records = await recordsAbout(data.user.id);
    assert.deepEqual(records, [
      {
        action: "ADMINISTRATOR_CREATED",
        actorType: "ADMIN",
        userId: actor.id,
        details: { changedFields: ["email", "name", "role"] },
      },
    ]);
    assert.equal(JSON.stringify(records).includes(data.temporaryPassword), false);
  });

  it("records who edited, deactivated and reactivated an administrator", async () => {
    const edited = await send("PUT", `/admin/users/${target.id}`, { name: "Edited" });
    const deactivated = await send("POST", `/admin/users/${target.id}/deactivate`);
    const reactivated = await send("POST", `/admin/users/${target.id}/activate`);

    assert.deepEqual([edited.status, deactivated.status, reactivated.status], [200, 200, 200]);
    const by = { actorType: "ADMIN", userId: actor.id };
    assert.deepEqual(await recordsAbout(target.id), [
      { action: "ADMINISTRATOR_UPDATED", ...by, details: { changedFields: ["name"] } },
      { action: "ADMINISTRATOR_DEACTIVATED", ...by, details: { changedFields: ["isActive"] } },
      { action: "ADMINISTRATOR_REACTIVATED", ...by, details: { changedFields: ["isActive"] } },
    ]);
  });

  it("closes every open session of the administrator it deactivates", async () => {
    await administrators.signIn(app, target);

    const deactivated = await send("POST", `/admin/users/${target.id}/deactivate`);

    assert.equal(deactivated.status, 200);
    const sessions = await prisma.adminSession.findMany({
      where: { userId: target.id },
      select: { isActive: true, revokeReason: true },
    });
    assert.deepEqual(sessions, [{ isActive: false, revokeReason: "ACCOUNT_SUSPENDED" }]);
  });

  it("answers 400 and changes nothing when the role name does not resolve", async () => {
    const refused = await send("PUT", `/admin/users/${target.id}`, {
      role: `NONE-${randomUUID()}`,
    });

    assert.equal(refused.status, 400);
    const stored = await prisma.adminUser.findUniqueOrThrow({
      where: { id: target.id },
      select: { role: { select: { name: true } } },
    });
    assert.equal(stored.role.name, "ADMIN");
    assert.deepEqual(await recordsAbout(target.id), []);
  });

  it("keeps neither a created administrator nor a deactivation whose audit record cannot be written", async () => {
    await administrators.signIn(app, target);
    const auditLog = app.container!.resolve<AuditLogRepository>(TOKENS.AuditLogRepository);
    const failing = mock.method(auditLog, "create", async () => {
      throw new Error("the fixture's audit write fails");
    });
    const email = `never-${randomUUID()}@test.invalid`;

    const created = await send("POST", "/admin/users", { email, name: "Never", role: "ADMIN" });
    const deactivated = await send("POST", `/admin/users/${target.id}/deactivate`);
    failing.mock.restore();

    assert.deepEqual([created.status, deactivated.status], [500, 500]);
    assert.equal(await prisma.adminUser.count({ where: { email } }), 0);
    const stored = await prisma.adminUser.findUniqueOrThrow({
      where: { id: target.id },
      select: { isActive: true, sessions: { select: { isActive: true } } },
    });
    assert.deepEqual(stored, { isActive: true, sessions: [{ isActive: true }] });
  });
});
