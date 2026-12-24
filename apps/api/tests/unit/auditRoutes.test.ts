/**
 * @file auditRoutes.test.ts
 * @description Unit tests for auditRoutes. Uses in-memory mocked Prisma stores
 *              and a real Fastify instance with full DI container.
 * @layer infrastructure
 */

import { describe, it, beforeAll, afterAll, expect, vi } from "vitest";
import { createMockPrismaModule } from "./helpers/mockPrisma.js";

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma, stores } = createMockPrismaModule();

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

vi.mock("../../src/admin/auth/adminAuthMiddleware.js", async () => {
  const { createAdminAuthMock } = await import("./helpers/mockAuthMiddleware.js");
  return createAdminAuthMock();
});

vi.mock("../../src/lib/logger.js", () => {
  const noop = vi.fn();
  const noopLogger = {
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    trace: noop,
    fatal: noop,
    child: () => noopLogger,
  };
  return {
    logger: noopLogger,
    authLogger: noopLogger,
    createLogger: () => noopLogger,
  };
});

// ---------------------------------------------------------------------------
// Import SUT after mocks are in place
// ---------------------------------------------------------------------------

const Fastify = (await import("fastify")).default;
const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
const { auditRoutes } = await import("../../src/audit/auditRoutes.js");
const { AuditService } = await import("../../src/audit/auditService.js");

// AuditService is resolved from the container by the routes; this direct instance
// (same mock prisma store) is used by the test to seed audit rows.
const auditService = new AuditService(mockPrisma.prisma as never);
const { createRouteTestContainer } = await import("./helpers/testContainer.js");
const { createTestAdminUser } = await import("./admin/adminTestHelper.js");

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

async function createTestApp() {
  const app = Fastify({ logger: false });

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const container = createRouteTestContainer({ prisma: mockPrisma.prisma as never });

  app.decorate("container", container);

  await app.register(auditRoutes);

  return app;
}

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const timestamp = Date.now();
const adminEmail = `admin-audit-${timestamp}@example.com`;
const superAdminEmail = `superadmin-audit-${timestamp}@example.com`;
const testPassword = "TestPassword123!";

let app: ReturnType<typeof Fastify>;
let adminToken: string;
let superAdminToken: string;
let adminUserId: string;

describe("auditRoutes Unit Tests", () => {
  beforeAll(async () => {
    stores.adminUser.clear();
    stores.adminSession.clear();
    stores.auditLog.clear();

    app = await createTestApp();

    const admin = await createTestAdminUser({
      email: adminEmail,
      name: "Admin User",
      password: testPassword,
      role: "ADMIN",
    });
    adminUserId = admin.user.id;
    adminToken = admin.token;

    const superAdmin = await createTestAdminUser({
      email: superAdminEmail,
      name: "Super Admin User",
      password: testPassword,
      role: "SUPER_ADMIN",
    });
    superAdminToken = superAdmin.token;

    // Create test audit logs
    await auditService.log({
      userId: adminUserId,
      action: "TEST_ACTION",
      resource: "TestResource",
      resourceId: "test-123",
      ipAddress: "127.0.0.1",
      userAgent: "test-agent",
      success: true,
    });
  });

  afterAll(async () => {
    await app.close();
  });

  describe("GET /admin/audit/logs", () => {
    it("should get audit logs with admin token", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/logs",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.data?.logs)).toBeTruthy();
    });

    it("should filter by userId", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/admin/audit/logs?userId=${adminUserId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data?.filters?.userId).toBeTruthy();
    });

    it("should filter by action", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/logs?action=TEST_ACTION",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
    });

    it("should filter by date range", async () => {
      const startDate = new Date(Date.now() - 86400000).toISOString();
      const endDate = new Date().toISOString();

      const response = await app.inject({
        method: "GET",
        url: `/admin/audit/logs?startDate=${startDate}&endDate=${endDate}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
    });

    it("should paginate results", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/logs?limit=10&offset=0",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
    });

    it("should reject without authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/logs",
      });

      expect(response.statusCode).toBe(401);
    });

    it("should reject invalid limit", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/logs?limit=2000",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("GET /admin/audit/stats", () => {
    it("should get audit statistics", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/stats",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data?.stats).toBeTruthy();
    });

    it("should filter stats by userId", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/admin/audit/stats?userId=${adminUserId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
    });

    it("should filter stats by date range", async () => {
      const startDate = new Date(Date.now() - 86400000).toISOString();
      const endDate = new Date().toISOString();

      const response = await app.inject({
        method: "GET",
        url: `/admin/audit/stats?startDate=${startDate}&endDate=${endDate}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
    });

    it("should reject without authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/stats",
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("GET /admin/audit/export", () => {
    it("should export audit logs as JSON with super admin", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/export?format=json",
        headers: { authorization: `Bearer ${superAdminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.export_date).toBeTruthy();
      expect(Array.isArray(body.logs)).toBeTruthy();
    });

    it("should export audit logs as CSV with super admin", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/export?format=csv",
        headers: { authorization: `Bearer ${superAdminToken}` },
      });

      expect(response.statusCode).toBe(200);
      expect(response.headers["content-type"]?.toString().includes("text/csv")).toBeTruthy();
      expect(
        response.headers["content-disposition"]?.toString().includes("attachment")
      ).toBeTruthy();
      expect(response.body.includes("Timestamp")).toBeTruthy();
    });

    it("should filter export by date range", async () => {
      const startDate = new Date(Date.now() - 86400000).toISOString();
      const endDate = new Date().toISOString();

      const response = await app.inject({
        method: "GET",
        url: `/admin/audit/export?format=json&startDate=${startDate}&endDate=${endDate}`,
        headers: { authorization: `Bearer ${superAdminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.filters).toBeTruthy();
    });

    it("should reject without super admin role", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/export",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(403);
    });

    it("should reject without authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/audit/export",
      });

      expect(response.statusCode).toBe(401);
    });
  });
});
