/**
 * @file administratorFixtures.ts
 * @description Administrators of the integration suites, created over the owner channel and signed
 *              in through the live sign-in, so that the token a suite sends belongs to a session
 *              the database holds.
 * @layer infrastructure
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { hashPassword } from "../../../src/auth/passwordHashing.js";

const PASSWORD = "Fixture-Administrator-Pw-8r!";

/** One administrator a suite created. */
export interface AdministratorFixture {
  readonly id: string;
  readonly email: string;
}

/** The tokens of one session, as the sign-in answers them. */
export interface AdministratorSession {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly csrfToken: string;
}

/**
 * @function makeAdministratorFixtures
 * @description Builds the fixtures of one suite over its owner-channel client.
 * @param prisma - The owner-channel client
 * @returns `password`, the one every administrator it creates signs in with; `create`, which stores an active administrator of a role; `signIn`, which opens a
 *   session of one through `POST /admin/auth/login`; and `remove`, which deletes every
 *   administrator the suite created or names, with its sessions and audit records
 */
export function makeAdministratorFixtures(prisma: PrismaClient) {
  const createdIds: string[] = [];

  return {
    password: PASSWORD,

    async create(roleName: string): Promise<AdministratorFixture> {
      // Upsert rather than create: the administration roles are shared seed rows, which a suite
      // neither depends on nor deletes.
      const role = await prisma.role.upsert({
        where: { name: roleName },
        update: {},
        create: { name: roleName },
      });
      const email = `administrator-${randomUUID()}@test.invalid`;
      const { id } = await prisma.adminUser.create({
        data: {
          email,
          name: "Fixture Administrator",
          roleId: role.id,
          passwordHash: await hashPassword(PASSWORD),
          emailVerified: true,
        },
        select: { id: true },
      });
      createdIds.push(id);
      return { id, email };
    },

    async signIn(
      app: FastifyInstance,
      administrator: AdministratorFixture
    ): Promise<AdministratorSession> {
      const res = await app.inject({
        method: "POST",
        url: "/admin/auth/login",
        payload: { email: administrator.email, password: PASSWORD },
      });
      assert.equal(res.statusCode, 200, "the fixture administrator must be able to sign in");
      return (res.json() as { data: { tokens: AdministratorSession } }).data.tokens;
    },

    async remove(alsoIds: readonly string[] = []): Promise<void> {
      const ids = [...createdIds, ...alsoIds];
      await prisma.auditLog.deleteMany({
        where: { OR: [{ userId: { in: ids } }, { resourceId: { in: ids } }] },
      });
      await prisma.adminSession.deleteMany({ where: { userId: { in: ids } } });
      await prisma.adminUser.deleteMany({ where: { id: { in: ids } } });
    },
  };
}
