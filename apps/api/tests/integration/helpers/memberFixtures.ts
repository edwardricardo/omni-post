/**
 * @file memberFixtures.ts
 * @description Members of the integration suites, created over the owner channel, and the access
 *              tokens that name them. The guard reads the Member's row on every request and
 *              compares its role id with the token's, so a token is signed from a row the database
 *              holds. For a suite that composes its own container, it also registers the store the
 *              guard reads.
 * @layer infrastructure
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import { RedisCacheManager } from "@adapters/cache-redis";
import { signCustomerAccessToken, type CustomerJwtPayload } from "../../../src/auth/customerJwt.js";
import type { Container } from "../../../src/infrastructure/container/Container.js";
import { setupCustomerAuthUseCases } from "../../../src/infrastructure/container/setupCustomerAuthUseCases.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { getRedisUrl } from "../../../src/lib/redis.js";

/** The levels `infra/prisma/seed.ts` gives the Members' roles, for a database it has not seeded. */
const ROLE_LEVELS = { OWNER: 100, MANAGER: 50, MEMBER: 20, VIEWER: 10 } as const;

/** The name of a Members' role. */
export type MemberRoleName = keyof typeof ROLE_LEVELS;

/** What a token states of its Member; a `CustomerUser` row a suite created itself is one. */
export interface MemberRow {
  readonly id: string;
  readonly accountId: string;
  readonly roleId: string | null;
  /** The role's name, `OWNER` when it is left out */
  readonly roleName?: MemberRoleName;
}

/** One Member the fixtures created. */
export interface MemberFixture extends MemberRow {
  readonly email: string;
  readonly roleId: string;
  readonly roleName: MemberRoleName;
}

/** The fixtures of one suite. */
export type MemberFixtures = ReturnType<typeof makeMemberFixtures>;

/** The claims of a Member's access token, in a session of its own and with no permission. */
function claimsOf(member: MemberRow): Omit<CustomerJwtPayload, "type"> {
  return {
    sub: member.id,
    sid: randomUUID(),
    accountId: member.accountId,
    // The sign-in writes an empty id for a Member with no role, and the guard compares with that.
    roleId: member.roleId ?? "",
    roleName: member.roleName ?? "OWNER",
    permissions: [],
  };
}

/**
 * @function memberBearerOf
 * @description The `Authorization` header of a Member.
 * @param member - The Member's row
 * @returns The header's value, with a newly signed access token
 */
export function memberBearerOf(member: MemberRow): string {
  return `Bearer ${signCustomerAccessToken(claimsOf(member))}`;
}

/**
 * @function makeMemberFixtures
 * @description Builds the fixtures of one suite over its owner-channel client.
 * @param prisma - The owner-channel client
 * @returns `roleIdOf`, which finds a shared role by its name or creates it; `create`, which stores
 *   an active Member of an Organization; `claimsFor` and `bearerFor`, the claims and the signed
 *   header of the Member last created in an Organization; and `remove`, which deletes the Members
 *   created here or named, and then the roles created here, except one another row still holds
 */
export function makeMemberFixtures(prisma: PrismaClient) {
  const members = new Map<string, MemberFixture>();
  const createdMemberIds: string[] = [];
  const createdRoleIds: string[] = [];

  async function roleIdOf(name: MemberRoleName): Promise<string> {
    const existing = await prisma.customerRole.findUnique({ where: { name } });
    if (existing) return existing.id;
    const created = await prisma.customerRole.create({
      data: { name, description: `Fixture ${name}`, level: ROLE_LEVELS[name] },
    });
    createdRoleIds.push(created.id);
    return created.id;
  }

  function memberIn(accountId: string): MemberFixture {
    const member = members.get(accountId);
    assert.ok(member, `the suite created no fixture Member in the Organization ${accountId}`);
    return member;
  }

  return {
    roleIdOf,

    async create(
      accountId: string,
      {
        roleName = "OWNER",
        passwordHash = "ignored-for-test",
      }: { roleName?: MemberRoleName; passwordHash?: string } = {}
    ): Promise<MemberFixture> {
      const roleId = await roleIdOf(roleName);
      const email = `member-${randomUUID()}@test.invalid`;
      const { id } = await prisma.customerUser.create({
        data: {
          accountId,
          email,
          passwordHash,
          firstName: "Fixture",
          lastName: roleName,
          roleId,
        },
      });
      const member = { id, accountId, email, roleId, roleName };
      createdMemberIds.push(id);
      members.set(accountId, member);
      return member;
    },

    claimsFor: (accountId: string) => claimsOf(memberIn(accountId)),

    bearerFor: (accountId: string): string => memberBearerOf(memberIn(accountId)),

    async remove(alsoMemberIds: readonly string[] = []): Promise<void> {
      const memberIds = [...createdMemberIds.splice(0), ...alsoMemberIds];
      members.clear();
      await prisma.customerUser.deleteMany({ where: { id: { in: memberIds } } });
      // A role is shared by its name and `CustomerUser.roleId` restricts its removal, so one that
      // a row of another origin took meanwhile stays.
      await prisma.customerRole.deleteMany({
        where: { id: { in: createdRoleIds.splice(0) }, users: { none: {} } },
      });
    },
  };
}

/**
 * @function registerMemberSessionState
 * @description Registers in a suite's own container the store the guard reads a Member's session
 *   from, through the registration the application itself runs: the real adapter over the
 *   container's Prisma client and over Redis. The Redis connection closes with the app.
 * @param app - The app under test, before it is ready
 * @param container - The container the app is decorated with, its Prisma client registered
 */
export function registerMemberSessionState(app: FastifyInstance, container: Container): void {
  const cacheManager = new RedisCacheManager({ redisUrl: getRedisUrl(), keyPrefix: "api:" });
  container.registerInstance(TOKENS.RedisCacheManager, cacheManager);
  setupCustomerAuthUseCases(container);
  app.addHook("onClose", async () => {
    await cacheManager.close();
  });
}
