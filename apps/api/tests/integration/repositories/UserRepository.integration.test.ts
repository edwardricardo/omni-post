/**
 * Comprehensive Tests for UserRepository (UserRepository.ts)
 *
 * This test suite validates the user data access layer that centralizes user lookups.
 *
 * Tests cover:
 * - findById - Basic user lookup without active check
 * - findByEmail - Email-based lookup with case normalization
 * - Error handling for users that do not exist
 * - Email case normalization
 * - Edge cases and concurrent operations
 *
 * Run with: pnpm --filter @apps/api exec node --conditions development --import tsx --test
 *   tests/integration/repositories/UserRepository.integration.test.ts
 *
 * @file UserRepository.integration.test.ts
 * @description Tests for UserRepository - user lookups
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaAdminUserRepository } from "../../../src/infrastructure/repositories/PrismaAdminUserRepository.js";
import { createSeedPrismaClient } from "../helpers/seedPrismaClient.js";

/**
 * Fixture AND subject channel: the suite proves the centralised user lookups, which are keyed
 * by user identity rather than by tenant.
 */
const prisma = createSeedPrismaClient();

// ========================================
// TEST DATA SETUP & TEARDOWN
// ========================================

let testUserIds: string[] = [];

/**
 * Resolve a role id by name, creating it if absent. Roles are DB-driven
 * (the Role table) and seeded in production; tests upsert idempotently and
 * leave them in place (shared, never torn down).
 */
async function ensureRoleId(name: string): Promise<string> {
  const role = await prisma.role.upsert({
    where: { name },
    update: {},
    create: { name },
  });
  return role.id;
}

async function setupTestData() {
  await teardownTestData();

  const uniqueId = `${Date.now()}-${Math.random().toString(36).substring(7)}`;

  const adminRoleId = await ensureRoleId("ADMIN");
  const supportRoleId = await ensureRoleId("SUPPORT");
  const superAdminRoleId = await ensureRoleId("SUPER_ADMIN");

  // User 1: Active admin user
  const user1 = await prisma.adminUser.create({
    data: {
      name: "Active Admin",
      email: `active-admin-${uniqueId}@example.com`,
      passwordHash: "hashed_password_1",
      roleId: adminRoleId,
      isActive: true,
    },
  });
  testUserIds.push(user1.id);

  // User 2: Active support user
  const user2 = await prisma.adminUser.create({
    data: {
      name: "Active Support",
      email: `active-user-${uniqueId}@example.com`,
      passwordHash: "hashed_password_2",
      roleId: supportRoleId,
      isActive: true,
    },
  });
  testUserIds.push(user2.id);

  // User 3: Inactive user
  const user3 = await prisma.adminUser.create({
    data: {
      name: "Inactive User",
      email: `inactive-user-${uniqueId}@example.com`,
      passwordHash: "hashed_password_3",
      roleId: supportRoleId,
      isActive: false,
    },
  });
  testUserIds.push(user3.id);

  // User 4: Active super admin
  const user4 = await prisma.adminUser.create({
    data: {
      name: "Super Admin",
      email: `superadmin-${uniqueId}@example.com`,
      passwordHash: "hashed_password_4",
      roleId: superAdminRoleId,
      isActive: true,
    },
  });
  testUserIds.push(user4.id);

  // User 5: Another inactive user
  const user5 = await prisma.adminUser.create({
    data: {
      name: "Another Inactive",
      email: `another-inactive-${uniqueId}@example.com`,
      passwordHash: "hashed_password_5",
      roleId: supportRoleId,
      isActive: false,
    },
  });
  testUserIds.push(user5.id);
}

async function teardownTestData() {
  if (testUserIds.length > 0) {
    await prisma.adminUser.deleteMany({ where: { id: { in: testUserIds } } });
    testUserIds = [];
  }
}

// ========================================
// TESTS: Basic Repository Operations
// ========================================

// ========================================
// TESTS: findById
// ========================================

describe("UserRepository - findById", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("returns user when it exists", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findById(testUserIds[0]!);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.id, testUserIds[0]);
      assert.ok(result.value.email);
      assert.ok(result.value.role);
    }
  });

  it("returns inactive user without error", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findById(testUserIds[2]!);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.id, testUserIds[2]);
      assert.equal(result.value.isActive, false);
    }
  });

  it("returns NOT_FOUND error when user does not exist", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findById("non-existent-user-id");

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "NOT_FOUND");
    }
  });

  it("returns the public credential-free user fields", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findById(testUserIds[0]!);

    assert.ok(result.ok);
    if (result.ok) {
      assert.ok(result.value.email);
      assert.ok(result.value.role);
      assert.ok(typeof result.value.isActive === "boolean");
      // A1 credential-DTO split: findById returns the credential-free
      // ONLY by the credential-bearing reads (findCredentialsByEmail).
      assert.ok(!("passwordHash" in result.value));
    }
  });
});

// ========================================
// TESTS: findByEmail
// ========================================

describe("UserRepository - findByEmail", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("returns user when email matches", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const user = await prisma.adminUser.findUnique({
      where: { id: testUserIds[0]! },
    });

    const result = await repo.findByEmail(user!.email);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.email, user!.email);
    }
  });

  it("normalizes email to lowercase", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const user = await prisma.adminUser.findUnique({
      where: { id: testUserIds[0]! },
    });

    const mixedCaseEmail = user!.email
      .split("@")
      .map((part, i) => (i === 0 ? part.toUpperCase() : part.toLowerCase()))
      .join("@");

    const result = await repo.findByEmail(mixedCaseEmail);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.id, testUserIds[0]);
    }
  });

  it("returns inactive user without error", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const user = await prisma.adminUser.findUnique({
      where: { id: testUserIds[2]! },
    });

    const result = await repo.findByEmail(user!.email);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.isActive, false);
    }
  });

  it("returns NOT_FOUND error when email does not exist", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findByEmail("nonexistent@example.com");

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "NOT_FOUND");
    }
  });

  it("handles emails with special characters", async () => {
    const uniqueId = `${Date.now()}-${Math.random().toString(36).substring(7)}`;
    const specialEmail = `test+special.email-${uniqueId}@example.com`;

    const specialUser = await prisma.adminUser.create({
      data: {
        name: "Special Email User",
        email: specialEmail,
        passwordHash: "hashed",
        roleId: await ensureRoleId("SUPPORT"),
        isActive: true,
      },
    });

    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findByEmail(specialEmail);

    assert.ok(result.ok);

    await prisma.adminUser.delete({ where: { id: specialUser.id } });
  });
});

// ========================================
// TESTS: Edge Cases and Concurrent Operations
// ========================================

describe("UserRepository - Edge Cases", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("handles concurrent reads correctly", async () => {
    const repo = new PrismaAdminUserRepository(prisma);

    const results = await Promise.all([
      repo.findById(testUserIds[0]!),
      repo.findById(testUserIds[1]!),
      repo.findById(testUserIds[2]!),
    ]);

    assert.ok(results.every((r) => r.ok));
  });

  it("handles empty string user ID gracefully", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findById("");

    assert.equal(result.ok, false);
  });

  it("handles empty string email gracefully", async () => {
    const repo = new PrismaAdminUserRepository(prisma);
    const result = await repo.findByEmail("");

    assert.equal(result.ok, false);
  });
});
