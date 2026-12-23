/**
 * @file AccountQueryRepository.integration.test.ts
 * @description Integration tests for PrismaAccountQueryRepository (CQRS read
 *              side) against a real PostgreSQL database. Covers findWithProjects,
 *              findById and edge cases.
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaAccountQueryRepository } from "../../../src/infrastructure/repositories/PrismaAccountQueryRepository.js";
import { createSeedPrismaClient } from "../helpers/seedPrismaClient.js";

/**
 * Fixture AND subject channel. The suite proves the read model's query shape — joins and
 * lookups by id — not row security, and the repository under test is
 * constructed from this same client. Isolation for these models is proved by the
 * `integration:tenant-isolation` batch, on the application role, with the guard composed.
 */
const prisma = createSeedPrismaClient();

// ========================================
// TEST DATA SETUP & TEARDOWN
// ========================================

let testAccountIds: string[] = [];
let testProjectIds: string[] = [];

async function setupTestData() {
  // Clean up any existing test data
  await teardownTestData();

  // Create multiple test accounts
  const uniqueId = `${Date.now()}-${Math.random().toString(36).substring(7)}`;

  // Account 1: Basic account with projects
  const account1 = await prisma.account.create({
    data: {
      name: "Test Account 1",
      email: `test-account-1-${uniqueId}@example.com`,
      isOnTrial: false,
    },
  });
  testAccountIds.push(account1.id);

  // Create projects for account 1
  const project1 = await prisma.project.create({
    data: {
      name: "Project 1",
      accountId: account1.id,
    },
  });
  testProjectIds.push(project1.id);

  const project2 = await prisma.project.create({
    data: {
      name: "Project 2",
      accountId: account1.id,
    },
  });
  testProjectIds.push(project2.id);

  // Account 2: account on trial expiring soon
  const account2 = await prisma.account.create({
    data: {
      name: "Test Account 2",
      email: `test-account-2-${uniqueId}@example.com`,
      isOnTrial: true,
      trialEndDate: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000), // 2 days from now
    },
  });
  testAccountIds.push(account2.id);

  // Account 3: Trial expiring in 10 days
  const account3 = await prisma.account.create({
    data: {
      name: "Test Account 3",
      email: `test-account-3-${uniqueId}@example.com`,
      isOnTrial: true,
      trialEndDate: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000), // 10 days from now
    },
  });
  testAccountIds.push(account3.id);

  // Account 4: Trial already expired (start precedes end per the
  // Account_trial_date_range_check constraint: trialStartDate <= trialEndDate).
  const account4 = await prisma.account.create({
    data: {
      name: "Test Account 4",
      email: `test-account-4-${uniqueId}@example.com`,
      isOnTrial: true,
      trialStartDate: new Date(Date.now() - 31 * 24 * 60 * 60 * 1000), // 31 days ago
      trialEndDate: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000), // 1 day ago
    },
  });
  testAccountIds.push(account4.id);
}

async function teardownTestData() {
  try {
    // Clean up in reverse order
    if (testProjectIds.length > 0) {
      await prisma.post.deleteMany({ where: { projectId: { in: testProjectIds } } });
      await prisma.channel.deleteMany({ where: { projectId: { in: testProjectIds } } });
      await prisma.project.deleteMany({ where: { id: { in: testProjectIds } } });
      testProjectIds = [];
    }

    if (testAccountIds.length > 0) {
      await prisma.account.deleteMany({ where: { id: { in: testAccountIds } } });
      testAccountIds = [];
    }
  } catch {
    // Defensive cleanup: swallow errors to prevent test pollution
  }
}

// ========================================
// TESTS: Basic Repository Operations
// ========================================

// ========================================
// TESTS: findWithProjects
// ========================================

describe("AccountQueryRepository - findWithProjects", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("returns account with projects when account exists", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findWithProjects(testAccountIds[0]!);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.id, testAccountIds[0]);
      assert.ok(Array.isArray(result.value.projects));
      assert.equal(result.value.projects.length, 2);
    }
  });

  it("returns NOT_FOUND error when account does not exist", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findWithProjects("non-existent-account-id");

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "NOT_FOUND");
    }
  });

  it("includes empty projects array when account has no projects", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findWithProjects(testAccountIds[1]!);

    assert.ok(result.ok);
    if (result.ok) {
      assert.ok(Array.isArray(result.value.projects));
      assert.equal(result.value.projects.length, 0);
    }
  });
});

// ========================================
// TESTS: findById
// ========================================

describe("AccountQueryRepository - findById", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("returns account when it exists", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findById(testAccountIds[0]!);

    assert.ok(result.ok);
    if (result.ok) {
      assert.equal(result.value.id, testAccountIds[0]);
      assert.ok(result.value.email);
      assert.equal(typeof result.value.isOnTrial, "boolean");
    }
  });

  it("returns NOT_FOUND error when account does not exist", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findById("non-existent-account-id");

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error, "NOT_FOUND");
    }
  });

  it("does not include projects relationship", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findById(testAccountIds[0]!);

    assert.ok(result.ok);
    if (result.ok) {
      // findById returns the flat AccountDto — no projects relation.
      assert.equal((result.value as { projects?: unknown }).projects, undefined);
    }
  });
});

// ========================================
// TESTS: Edge Cases and Error Handling
// ========================================

describe("AccountQueryRepository - Edge Cases", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("handles concurrent reads correctly", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);

    const results = await Promise.all([
      repo.findById(testAccountIds[0]!),
      repo.findById(testAccountIds[1]!),
      repo.findById(testAccountIds[2]!),
    ]);

    assert.ok(results.every((r) => r.ok));
  });

  it("handles empty string account ID gracefully", async () => {
    const repo = new PrismaAccountQueryRepository(prisma);
    const result = await repo.findById("");

    assert.ok(!result.ok);
  });
});
