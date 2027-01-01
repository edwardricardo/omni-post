/**
 * @file teamRoutes.test.ts
 * @description Unit tests for team management HTTP endpoints.
 *   Uses mocked Prisma stores and a real Fastify instance to test HTTP endpoint behavior.
 * @layer infrastructure
 */

import { randomBytes } from "node:crypto";
import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from "vitest";
import { createMockPrismaModule, createStore, buildModelMock } from "../helpers/mockPrisma.js";
import type { InviteTeamMemberUseCase } from "@core/team/InviteTeamMemberUseCase.js";
import type { UpdateTeamMemberRoleUseCase } from "@core/team/UpdateTeamMemberRoleUseCase.js";
import type { RemoveTeamMemberUseCase } from "@core/team/RemoveTeamMemberUseCase.js";
import {
  createCustomerRoleMocks,
  decorateCustomerUserMockWithRoleHydration,
  getCustomerRoleId,
} from "../helpers/seedCustomerRoles.js";

// Provide a valid 256-bit key so EncryptionService (resolved transitively by
// InviteTeamMemberUseCase → PlatformCredentialService) doesn't throw.
if (!process.env.PLATFORM_ENCRYPTION_KEY) {
  process.env.PLATFORM_ENCRYPTION_KEY = randomBytes(32).toString("base64");
}

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma } = createMockPrismaModule();

const customerUserStore = createStore<Record<string, unknown>>();
const customerUserMock = buildModelMock(customerUserStore, {
  isActive: true,
  roleId: "role-member",
  isEmailVerified: false,
  mfaEnabled: false,
  invitedBy: null,
  inviteToken: null,
  inviteTokenExpiry: null,
  deletedAt: null,
});

// Customer-side RBAC: 4 canon roles + 118 permissions seeded into mock stores,
// with permission-include hydration shims attached. Mirrors infra/prisma/seed.ts.
const customerRoleMocks = createCustomerRoleMocks();
decorateCustomerUserMockWithRoleHydration(customerUserMock, customerRoleMocks);

const extraModels = {
  customerUser: customerUserMock,
  customerRole: customerRoleMocks.customerRoleMock,
  customerRolePermission: customerRoleMocks.customerRolePermissionMock,
  projectMember: buildModelMock(createStore()),
  post: buildModelMock(createStore()),
};
Object.assign(mockPrisma.prisma, extraModels);

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

vi.mock("../../../src/auth/customerAuthMiddleware.js", async () => {
  const { createCustomerAuthMock } = await import("../helpers/mockAuthMiddleware.js");
  return createCustomerAuthMock();
});

vi.mock("../../../src/lib/logger.js", () => {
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
  return { logger: noopLogger, authLogger: noopLogger, createLogger: () => noopLogger };
});

// ---------------------------------------------------------------------------
// Dynamic imports after mocks
// ---------------------------------------------------------------------------

const Fastify = (await import("fastify")).default;
const { teamRoutes } = await import("../../../src/team/teamRoutes.js");
const { createRouteTestContainer } = await import("../helpers/testContainer.js");
const { TOKENS } = await import("../../../src/infrastructure/container/types.js");
const { signCustomerAccessToken } = await import("../../../src/auth/customerJwt.js");

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

const timestamp = Date.now();

let app: import("fastify").FastifyInstance;
let adminToken: string;
let testAccountId: string;
let principalId: string;
let _testMemberId: string;

async function createTestApp() {
  const localApp = Fastify({ logger: false });
  const container = createRouteTestContainer({ prisma: mockPrisma.prisma as never });

  localApp.decorate("container", container);
  await localApp.register(teamRoutes);
  await localApp.ready();
  return { app: localApp, container };
}

type RoleName = Parameters<typeof getCustomerRoleId>[0];

/** Writes a Member of the test account straight to the store: no invitation makes an Owner. */
async function seedMember(roleName: RoleName, tag: string): Promise<string> {
  const member = await customerUserMock.create({
    data: {
      accountId: testAccountId,
      email: `${tag}-${timestamp}@example.com`,
      firstName: tag,
      lastName: "Member",
      passwordHash: "stored-hash",
      roleId: getCustomerRoleId(roleName),
    },
  });
  return member.id as string;
}

/** The access token of a signed-in Member of the test account. */
function tokenOf(memberId: string, roleName: RoleName): string {
  return signCustomerAccessToken({
    sub: memberId,
    sid: "fixture-session",
    accountId: testAccountId,
    roleId: getCustomerRoleId(roleName),
    roleName,
    permissions: [],
  });
}

describe("teamRoutes Unit Tests", () => {
  let container: ReturnType<typeof createRouteTestContainer>;

  beforeAll(async () => {
    const result = await createTestApp();
    app = result.app;
    container = result.container;

    // Create account via mock prisma
    const account = await (mockPrisma.prisma.account as { create: Function }).create({
      data: {
        email: `team-account-${timestamp}@example.com`,
        name: "Team Test Account",
        subscription: "PRO",
        maxProjects: 5,
      },
    });
    testAccountId = account.id;
  });

  // Each run of a case starts from the one Member who signs in, so what a case invites, changes or
  // removes reaches neither the next one nor the same one run again.
  beforeEach(async () => {
    customerUserStore.data.clear();
    principalId = await seedMember("OWNER", "principal");
    adminToken = tokenOf(principalId, "OWNER");
  });

  afterAll(async () => {
    await app.close();
  });

  describe("POST /team/invite", () => {
    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        payload: {
          accountId: testAccountId,
          email: "member@example.com",
          name: "New Member",
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it("invites a new team member successfully", async () => {
      const memberEmail = `member-${timestamp}@example.com`;
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: memberEmail,
          name: "New Member",
          role: "MEMBER",
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(201);
      expect(body.ok).toBe(true);
      expect(body.data?.id).toBeTruthy();
      _testMemberId = body.data.id;
    });

    it("rejects duplicate email in same account", async () => {
      const memberId = await seedMember("MEMBER", "duplicate");
      const memberEmail = `duplicate-${timestamp}@example.com`;
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: memberEmail,
          name: "Duplicate Member",
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(409);
      expect(body.ok).toBe(false);
      expect(body.error).toBe(`Member with email "${memberEmail}" already exists in this account`);
      const holders = await customerUserMock.findMany({ where: { email: memberEmail } });
      expect(holders.map(({ id }) => id)).toEqual([memberId]);
    });

    it("rejects invalid email format", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: "not-an-email",
          name: "Bad Email Member",
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it("rejects missing name", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: "valid@example.com",
          name: "",
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it("invites member with VIEWER role", async () => {
      const viewerEmail = `viewer-${timestamp}@example.com`;
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: viewerEmail,
          name: "Viewer Member",
          role: "VIEWER",
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(201);
      expect(body.ok).toBe(true);
    });

    it("answers 400 when the invitation names the owner role", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: `second-owner-${timestamp}@example.com`,
          name: "Second Owner",
          role: "OWNER",
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it("passes the signed-in Member to the use case as the inviter, whatever the body names", async () => {
      const execute = vi.spyOn(
        container.resolve<InviteTeamMemberUseCase>(TOKENS.InviteTeamMemberUseCase),
        "execute"
      );
      const invitation = {
        accountId: testAccountId,
        email: `invited-by-${timestamp}@example.com`,
        name: "Invited Member",
      };

      await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { ...invitation, invitedBy: "c3d4e5f6-a7b8-4c9d-8e0f-2a3b4c5d6e7f" },
      });

      expect(execute.mock.calls).toEqual([[{ ...invitation, invitedBy: principalId }]]);
      execute.mockRestore();
    });
  });

  describe("GET /team", () => {
    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/team?accountId=${testAccountId}`,
      });
      expect(response.statusCode).toBe(401);
    });

    it("lists team members for account", async () => {
      const email = `listed-${timestamp}@example.com`;
      const invited = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { accountId: testAccountId, email, name: "Listed Member" },
      });
      const response = await app.inject({
        method: "GET",
        url: `/team?accountId=${testAccountId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.data)).toBeTruthy();
      expect(body.data.length >= 2).toBeTruthy();

      // Verify DTO shape
      const listed = body.data.find((member: { email: string }) => member.email === email);
      expect(listed).toMatchObject({
        id: invited.json().data.id,
        email,
        fullName: "Listed Member",
        roleName: "MEMBER",
        isActive: true,
        isPendingInvitation: true,
      });
      expect(Number.isNaN(Date.parse(listed.joinedAt))).toBe(false);
    });
  });

  describe("PATCH /team/:id/role", () => {
    let ownerMemberId: string;
    let viewerMemberId: string;
    let targetMemberId: string;

    beforeEach(async () => {
      ownerMemberId = await seedMember("OWNER", "owner");
      viewerMemberId = await seedMember("VIEWER", "role-viewer");

      // Create a target member
      const targetEmail = `target-${timestamp}@example.com`;
      const targetResponse = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: targetEmail,
          name: "Target Member",
          role: "MEMBER",
        },
      });
      const targetBody = JSON.parse(targetResponse.body);
      targetMemberId = targetBody.data?.id;
    });

    it("updates the role as the signed-in Owner when the body names a changer that may not", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/team/${targetMemberId}/role`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          newRole: "VIEWER",
          changerMemberId: viewerMemberId,
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data?.updated).toBe(true);
    });

    it("rejects role update with insufficient hierarchy", async () => {
      // The signed-in Member is a VIEWER; the Owner its body names gives it nothing.
      const response = await app.inject({
        method: "PATCH",
        url: `/team/${ownerMemberId}/role`,
        headers: { authorization: `Bearer ${tokenOf(viewerMemberId, "VIEWER")}` },
        payload: {
          newRole: "MEMBER",
          changerMemberId: principalId,
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(403);
      expect(body.ok).toBe(false);
    });

    it("answers 403 when a VIEWER raises its own role in the name of an Owner", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/team/${viewerMemberId}/role`,
        headers: { authorization: `Bearer ${tokenOf(viewerMemberId, "VIEWER")}` },
        payload: { newRole: "MEMBER", changerMemberId: principalId },
      });

      expect(response.statusCode).toBe(403);
    });

    it("returns 404 for non-existent member", async () => {
      const fakeId = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
      const response = await app.inject({
        method: "PATCH",
        url: `/team/${fakeId}/role`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          newRole: "MEMBER",
          changerMemberId: ownerMemberId,
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(404);
      expect(body.ok).toBe(false);
    });

    it("rejects invalid role value", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/team/${targetMemberId}/role`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          newRole: "SUPERADMIN",
          changerMemberId: ownerMemberId,
        },
      });

      expect(response.statusCode).toBe(400);
    });

    it("passes the signed-in Member to the use case as the changer", async () => {
      const execute = vi.spyOn(
        container.resolve<UpdateTeamMemberRoleUseCase>(TOKENS.UpdateTeamMemberRoleUseCase),
        "execute"
      );

      await app.inject({
        method: "PATCH",
        url: `/team/${targetMemberId}/role`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { newRole: "VIEWER", changerMemberId: viewerMemberId },
      });

      expect(execute.mock.calls).toEqual([
        [{ memberId: targetMemberId, newRoleName: "VIEWER", changerMemberId: principalId }],
      ]);
      execute.mockRestore();
    });

    it("answers the same whether the body names no changer, another Member or a malformed id", async () => {
      const change = async (extra: Record<string, unknown>) => {
        const response = await app.inject({
          method: "PATCH",
          url: `/team/${targetMemberId}/role`,
          headers: { authorization: `Bearer ${adminToken}` },
          payload: { newRole: "VIEWER", ...extra },
        });
        return { status: response.statusCode, body: response.body };
      };

      const absent = await change({});

      expect(absent.status).toBe(200);
      expect(await change({ changerMemberId: viewerMemberId })).toEqual(absent);
      expect(await change({ changerMemberId: "not-an-id" })).toEqual(absent);
    });
  });

  describe("DELETE /team/:id", () => {
    let removableMemberId: string;
    let ownerForRemovalId: string;

    beforeEach(async () => {
      ownerForRemovalId = await seedMember("OWNER", "removal-owner");

      // Create a member to remove
      const removableEmail = `removable-${timestamp}@example.com`;
      const removableRes = await app.inject({
        method: "POST",
        url: "/team/invite",
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          accountId: testAccountId,
          email: removableEmail,
          name: "Removable Member",
          role: "MEMBER",
        },
      });
      removableMemberId = JSON.parse(removableRes.body).data?.id;
    });

    it("deactivates a member successfully", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/team/${removableMemberId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          changerMemberId: ownerForRemovalId,
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data?.removed).toBe(true);

      // Verify deactivation by listing
      const listResponse = await app.inject({
        method: "GET",
        url: `/team?accountId=${testAccountId}`,
        headers: { authorization: `Bearer ${adminToken}` },
      });
      const listBody = JSON.parse(listResponse.body);
      const removed = listBody.data.find((m: { id: string }) => m.id === removableMemberId);
      expect(removed).toBeTruthy();
      expect(removed.isActive).toBe(false);
    });

    it("rejects deactivation of owner", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/team/${ownerForRemovalId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          changerMemberId: ownerForRemovalId,
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(403);
      expect(body.ok).toBe(false);
    });

    it("returns 404 for non-existent member", async () => {
      const fakeId = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
      const response = await app.inject({
        method: "DELETE",
        url: `/team/${fakeId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: {
          changerMemberId: ownerForRemovalId,
        },
      });

      const body = JSON.parse(response.body);
      expect(response.statusCode).toBe(404);
      expect(body.ok).toBe(false);
    });

    it("passes the signed-in Member to the use case as the changer", async () => {
      const execute = vi.spyOn(
        container.resolve<RemoveTeamMemberUseCase>(TOKENS.RemoveTeamMemberUseCase),
        "execute"
      );

      await app.inject({
        method: "DELETE",
        url: `/team/${removableMemberId}`,
        headers: { authorization: `Bearer ${adminToken}` },
        payload: { changerMemberId: ownerForRemovalId },
      });

      expect(execute.mock.calls).toEqual([
        [{ memberId: removableMemberId, changerMemberId: principalId }],
      ]);
      execute.mockRestore();
    });

    it("answers the same with no body as with one that names another Member", async () => {
      const remove = async (payload?: Record<string, unknown>) => {
        const response = await app.inject({
          method: "DELETE",
          url: `/team/${removableMemberId}`,
          headers: { authorization: `Bearer ${adminToken}` },
          ...(payload !== undefined && { payload }),
        });
        return { status: response.statusCode, body: response.body };
      };

      const absent = await remove();

      expect(absent.status).toBe(200);
      expect(await remove({ changerMemberId: ownerForRemovalId })).toEqual(absent);
    });
  });
});
