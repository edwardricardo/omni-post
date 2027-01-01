/**
 * @file accountLifecycleRoutes.test.ts
 * @description Unit tests for the `/admin/accounts` routes of accountLifecycleRoutes and
 *              analyticsRoutes: the administrators' list, and a customer account's billing,
 *              grandfathering and settings, with the permission each one asks for.
 *              Uses in-memory mocked Prisma stores — no real database needed.
 * @layer infrastructure
 */

import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import { err, ok } from "@shared/types";
import { createMockPrismaModule } from "./helpers/mockPrisma.js";

// ---------------------------------------------------------------------------
// Mock setup — must come BEFORE any SUT imports
// ---------------------------------------------------------------------------

const { mockPrisma, stores } = createMockPrismaModule();

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

// ---------------------------------------------------------------------------
// Import SUT after mocks
// ---------------------------------------------------------------------------

const Fastify = (await import("fastify")).default;
const { serializerCompiler, validatorCompiler } = await import("fastify-type-provider-zod");
const { accountLifecycleRoutes } = await import("../../src/admin/accountLifecycleRoutes.js");
const { analyticsRoutes } = await import("../../src/admin/analyticsRoutes.js");
const { TOKENS } = await import("../../src/infrastructure/container/types.js");
const { createRouteTestContainer } = await import("./helpers/testContainer.js");
const { administratorHeaders } = await import("./helpers/sessionStateDouble.js");
const { generateAdminToken } = await import("./admin/adminTestHelper.js");

import type { FastifyInstance } from "fastify";

const ACCOUNT_ID = "a0000000-0000-4000-8000-000000000001";
const FUTURE = "2099-01-01T00:00:00.000Z";
const BILLING_VIEW = { accountId: ACCOUNT_ID, totalMonthly: 42 };

/** The headers of an administrator of the named role. */
function bearer(role: string): ReturnType<typeof administratorHeaders> {
  const name = role.toLowerCase();
  const token = generateAdminToken({ id: name, email: `${name}@example.com`, name, role });
  return administratorHeaders(token);
}

describe("accountLifecycleRoutes Unit Tests", () => {
  let app: FastifyInstance;
  let adminToken: string;
  const billing = {
    getAccountBilling: vi.fn(),
    updateGrandfathering: vi.fn(),
  };

  beforeEach(async () => {
    vi.resetAllMocks();
    billing.getAccountBilling.mockResolvedValue(ok(BILLING_VIEW));
    billing.updateGrandfathering.mockResolvedValue(ok({ effectiveAt: FUTURE }));

    app = Fastify({ logger: false });
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const container = createRouteTestContainer({ prisma: mockPrisma.prisma as never });
    container.registerInstance(TOKENS.CustomerAccountBillingService, billing);
    app.decorate("container", container);
    await app.register(accountLifecycleRoutes);
    await app.register(analyticsRoutes);

    adminToken = generateAdminToken({
      id: "admin",
      email: "admin@example.com",
      name: "Admin User",
      role: "ADMIN",
    });
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /admin/accounts", () => {
    it("should list accounts with pagination", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/accounts?page=1&limit=10",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.data?.accounts)).toBeTruthy();
      expect(body.data?.pagination).toBeTruthy();
      expect(body.data?.pagination?.page).toBe(1);
      expect(body.data?.pagination?.limit).toBe(10);
    });

    it("should filter accounts by role", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/accounts?role=ADMIN",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);

      expect(response.statusCode).toBe(200);
      expect(Array.isArray(body.data?.accounts)).toBeTruthy();
    });

    it("should filter accounts by active status", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/accounts?isActive=true",
        headers: { authorization: `Bearer ${adminToken}` },
      });

      expect(response.statusCode).toBe(200);
    });

    it("should reject without authentication", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/admin/accounts",
      });

      expect(response.statusCode).toBe(401);
    });
  });

  describe("GET /admin/accounts/:accountId/billing", () => {
    const url = `/admin/accounts/${ACCOUNT_ID}/billing`;

    it("returns the account's billing breakdown when the administrator may read billing", async () => {
      const response = await app.inject({ method: "GET", url, headers: bearer("SUPER_ADMIN") });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true, data: BILLING_VIEW });
      expect(billing.getAccountBilling.mock.calls).toEqual([[ACCOUNT_ID]]);
    });

    it("returns 404 when the account does not exist", async () => {
      billing.getAccountBilling.mockResolvedValue(
        err({ code: "NOT_FOUND", message: "Account not found" })
      );

      const response = await app.inject({ method: "GET", url, headers: bearer("SUPER_ADMIN") });

      expect(response.statusCode).toBe(404);
    });

    it("returns 401 and reads nothing when no token is presented", async () => {
      const response = await app.inject({ method: "GET", url });

      expect(response.statusCode).toBe(401);
      expect(billing.getAccountBilling).not.toHaveBeenCalled();
    });

    it("returns 403 naming billing:read when the role lacks it", async () => {
      const response = await app.inject({ method: "GET", url, headers: bearer("NO_BILLING") });

      expect(response.statusCode).toBe(403);
      expect(response.body).toContain("billing:read");
      expect(billing.getAccountBilling).not.toHaveBeenCalled();
    });
  });

  describe("PATCH /admin/accounts/:accountId/grandfathering", () => {
    const url = `/admin/accounts/${ACCOUNT_ID}/grandfathering`;

    it("returns the new expiry when the administrator may manage billing", async () => {
      const response = await app.inject({
        method: "PATCH",
        url,
        headers: bearer("SUPER_ADMIN"),
        payload: { effectiveAt: FUTURE },
      });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ ok: true, data: { effectiveAt: FUTURE } });
      expect(billing.updateGrandfathering.mock.calls).toEqual([[ACCOUNT_ID, new Date(FUTURE)]]);
    });

    it("returns 400 and writes nothing when the date is in the past", async () => {
      const response = await app.inject({
        method: "PATCH",
        url,
        headers: bearer("SUPER_ADMIN"),
        payload: { effectiveAt: "2000-01-01T00:00:00.000Z" },
      });

      expect(response.statusCode).toBe(400);
      expect(billing.updateGrandfathering).not.toHaveBeenCalled();
    });

    it("returns 403 naming billing:manage when the role lacks it", async () => {
      const response = await app.inject({
        method: "PATCH",
        url,
        headers: bearer("NO_BILLING"),
        payload: { effectiveAt: FUTURE },
      });

      expect(response.statusCode).toBe(403);
      expect(response.body).toContain("billing:manage");
      expect(billing.updateGrandfathering).not.toHaveBeenCalled();
    });
  });

  describe("PUT /admin/accounts/:id/settings", () => {
    const url = `/admin/accounts/${ACCOUNT_ID}/settings`;
    const projectLimit = () => stores.account.all().find((a) => a.id === ACCOUNT_ID)?.maxProjects;

    beforeEach(() => {
      stores.account.clear();
      stores.account.add({
        id: ACCOUNT_ID,
        email: "customer@example.com",
        name: "Customer",
        maxProjects: 1,
        deletedAt: null,
      });
    });

    it("stores and returns the new project limit when the administrator may manage accounts", async () => {
      const response = await app.inject({
        method: "PUT",
        url,
        headers: bearer("SUPER_ADMIN"),
        payload: { maxProjects: 7 },
      });

      expect(response.statusCode).toBe(200);
      expect(response.body).toContain('"maxProjects":7');
      expect(projectLimit()).toBe(7);
    });

    it("returns 403 naming account:manage and changes nothing when the role lacks it", async () => {
      const response = await app.inject({
        method: "PUT",
        url,
        headers: bearer("SUPPORT"),
        payload: { maxProjects: 7 },
      });

      expect(response.statusCode).toBe(403);
      expect(response.body).toContain("account:manage");
      expect(projectLimit()).toBe(1);
    });
  });
});
