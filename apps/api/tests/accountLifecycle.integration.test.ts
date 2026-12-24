/**
 * @file accountLifecycle.integration.test.ts
 * @description The administrators' list over a real database: its role filter returns the
 *              administrators of that role and leaves out every other.
 * @layer infrastructure
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaAdminUserRepository } from "../src/infrastructure/repositories/PrismaAdminUserRepository.js";
import { AccountLifecycleQueryService } from "../src/admin/accountLifecycleQueryService.js";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";

/** Fixture channel: this client plants the administrators the list reads back. */
const prisma = createSeedPrismaClient();

const adminUserRepo = new PrismaAdminUserRepository(prisma);
const accountLifecycleService = new AccountLifecycleQueryService(prisma);

/** Every role name the suite assigns, created when the database lacks it. */
const ROLE_NAMES = ["ADMIN", "SUPPORT"] as const;

describe("Account Lifecycle Management", () => {
  /** Every administrator the suite created, removed once the suite ends. */
  const createdAccountIds: string[] = [];
  /** The roles the suite had to create because the database lacked them. */
  const createdRoleIds: string[] = [];

  /** Creates one administrator of the named role. */
  async function createTestAccount({ role }: { role: (typeof ROLE_NAMES)[number] }) {
    const { id: roleId } = await prisma.role.findUniqueOrThrow({ where: { name: role } });
    const created = await adminUserRepo.create({
      email: `lifecycle-${randomUUID()}@example.com`,
      passwordHash: "not-a-hash-nobody-signs-in",
      name: "Test User",
      roleId,
      emailVerified: true,
    });
    createdAccountIds.push(created.id);
    return created;
  }

  before(async () => {
    for (const name of ROLE_NAMES) {
      const existing = await prisma.role.findUnique({ where: { name } });
      if (!existing) {
        const created = await prisma.role.create({ data: { name } });
        createdRoleIds.push(created.id);
      }
    }
    // The administrator the filter must leave out.
    await createTestAccount({ role: "ADMIN" });
  });

  after(async () => {
    // Administrators first: a role cannot be removed while one still holds it.
    await prisma.adminUser.deleteMany({ where: { id: { in: createdAccountIds } } });
    await prisma.role.deleteMany({ where: { id: { in: createdRoleIds } } });
  });

  describe("Account Listing", () => {
    it("should list accounts with role filter", async () => {
      const account = await createTestAccount({ role: "SUPPORT" });

      const result = await accountLifecycleService.listAccounts({
        role: "SUPPORT",
      });

      assert.ok(result.ok, `Failed to list accounts: ${result.ok ? "" : result.error}`);
      if (!result.ok) return;
      assert.ok(
        result.value.accounts.length > 0,
        "Should find at least one account with SUPPORT role"
      );
      // The filter is what this case proves: every account it returns has the requested role.
      assert.ok(
        result.value.accounts.every((acc) => acc.role === "SUPPORT"),
        "The role filter must exclude accounts of every other role"
      );

      // Find our test account
      const testAccount = result.value.accounts.find((acc) => acc.id === account.id);
      assert.ok(testAccount, "Test account should be in filtered results");
      assert.strictEqual(testAccount.role, "SUPPORT", "Account role should be SUPPORT");
    });
  });
});
