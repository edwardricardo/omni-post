/**
 * @file auth.integration.test.ts
 * @description Tests for Authentication Service
 * @layer infrastructure
 */
import { describe, it, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { AuthService } from "../src/auth/authService.js";
import { MfaService } from "../src/admin/auth/MfaService.js";
import { PrismaAdminMfaUserRepository } from "../src/infrastructure/adapters/PrismaAdminMfaUserRepository.js";
import { PrismaCustomerMfaUserRepository } from "../src/infrastructure/adapters/PrismaCustomerMfaUserRepository.js";
import { PrismaAdminUserRepository } from "../src/infrastructure/repositories/PrismaAdminUserRepository.js";
import { PrismaRoleRepository } from "../src/infrastructure/repositories/PrismaRoleRepository.js";
import { PrismaAdminSessionRepository } from "../src/infrastructure/repositories/PrismaAdminSessionRepository.js";
import { PrismaAuditLogRepository } from "../src/infrastructure/repositories/PrismaAuditLogRepository.js";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";

/**
 * Fixture channel. The subject is the authentication API over HTTP; this client plants the
 * users it logs in as and inspects what the API persisted.
 */
const prisma = createSeedPrismaClient();

const adminUserRepo = new PrismaAdminUserRepository(prisma);
const roleRepo = new PrismaRoleRepository(prisma);
const sessionRepo = new PrismaAdminSessionRepository(prisma);
const mfaService = new MfaService(
  new PrismaAdminMfaUserRepository(prisma),
  new PrismaCustomerMfaUserRepository(prisma),
  new PrismaAuditLogRepository(prisma)
);
const authService = new AuthService(
  adminUserRepo,
  mfaService,
  roleRepo,
  sessionRepo,
  new PrismaAuditLogRepository(prisma)
);

/**
 * Authentication Service Tests
 * Tests core authentication flows: registration and login
 */

describe("Authentication Service", () => {
  const testUsers: string[] = [];

  // Clean up all test users
  after(async () => {
    if (testUsers.length > 0) {
      await prisma.adminUser.deleteMany({
        where: {
          id: { in: testUsers },
        },
      });
    }
  });

  describe("Admin User Registration", () => {
    let userId: string;

    afterEach(async () => {
      if (userId) {
        await prisma.adminUser.delete({ where: { id: userId } }).catch(() => {});
        userId = "";
      }
    });

    it("should register a new admin user successfully", async () => {
      const email = `admin-${Date.now()}@test.com`;
      const result = await authService.registerAdmin(email, "password123", "Test Admin", "ADMIN");

      assert.ok(result.ok, `Registration failed: ${result.ok ? "" : result.error}`);
      assert.equal(result.value.email, email);
      assert.equal(result.value.role, "ADMIN");
      assert.ok(result.value.id);

      userId = result.value.id;
      testUsers.push(userId);
    });

    it("should register a super admin user successfully", async () => {
      const email = `superadmin-${Date.now()}@test.com`;
      const result = await authService.registerAdmin(
        email,
        "password123",
        "Super Admin",
        "SUPER_ADMIN"
      );

      assert.ok(result.ok, "Super admin registration should succeed");
      assert.equal(result.value.role, "SUPER_ADMIN");

      userId = result.value.id;
      testUsers.push(userId);
    });

    it("should reject duplicate email registration", async () => {
      const email = `duplicate-${Date.now()}@test.com`;

      // First registration
      const result1 = await authService.registerAdmin(email, "password123", "First User", "ADMIN");
      assert.ok(result1.ok, "First registration should succeed");
      userId = result1.value.id;
      testUsers.push(userId);

      // Duplicate registration
      const result2 = await authService.registerAdmin(email, "password123", "Second User", "ADMIN");
      assert.ok(!result2.ok, "Duplicate email should be rejected");
    });
  });

  describe("User Login", () => {
    let testEmail: string;
    let testUserId: string;

    beforeEach(async () => {
      testEmail = `login-${Date.now()}@test.com`;
      const registerResult = await authService.registerAdmin(
        testEmail,
        "password123",
        "Login Test User",
        "ADMIN"
      );
      assert.ok(registerResult.ok);
      testUserId = registerResult.value.id;
      testUsers.push(testUserId);
    });

    afterEach(async () => {
      if (testUserId) {
        await prisma.adminUser.delete({ where: { id: testUserId } }).catch(() => {});
      }
    });

    it("should reject invalid password", async () => {
      const result = await authService.login(
        { email: testEmail, password: "wrongpassword" },
        "127.0.0.1",
        "Test-User-Agent"
      );

      assert.ok(!result.ok, "Login with wrong password should fail");
      assert.ok(result.error);
    });

    it("should reject non-existent user", async () => {
      const result = await authService.login(
        { email: `nonexistent-${Date.now()}@test.com`, password: "password123" },
        "127.0.0.1",
        "Test-User-Agent"
      );

      assert.ok(!result.ok, "Login with non-existent email should fail");
    });
  });

  describe("Role-Based User Creation", () => {
    const createdUserIds: string[] = [];

    afterEach(async () => {
      for (const id of createdUserIds) {
        await prisma.adminUser.delete({ where: { id } }).catch(() => {});
      }
      createdUserIds.length = 0;
    });

    it("should create users with different roles", async () => {
      const roles: Array<"SUPER_ADMIN" | "ADMIN" | "SUPPORT"> = ["SUPER_ADMIN", "ADMIN", "SUPPORT"];

      for (const role of roles) {
        const email = `${role.toLowerCase()}-${Date.now()}@test.com`;
        const result = await authService.registerAdmin(email, "password123", `${role} User`, role);

        assert.ok(result.ok, `Should create ${role} user`);
        assert.equal(result.value.role, role);

        createdUserIds.push(result.value.id);
        testUsers.push(result.value.id);
      }

      assert.equal(createdUserIds.length, 3, "Should have created 3 users");
    });
  });
});
