/**
 * @file channelRoutes.test.ts
 * @description Unit tests for channelRoutes. Uses mocked Prisma stores and
 *              a real Fastify instance to test HTTP endpoint behavior.
 *
 * Tests the channel management endpoints:
 *   POST   /channels                    - create channel
 *   POST   /channels/bluesky/connect    - connect a Bluesky account by App Password
 *   GET    /channels/:channelId         - get channel by ID
 *   GET    /projects/:projectId/channels - list channels by project
 *   PUT    /channels/:channelId         - update channel
 *   PATCH  /channels/:channelId/set-primary - make a channel the primary of its Platform
 *   DELETE /channels/:channelId         - soft-delete channel
 *   DELETE /channels/:channelId/hard    - hard-delete (SUPER_ADMIN only)
 * @layer infrastructure
 */

import { describe, it, beforeAll, beforeEach, afterAll, afterEach, expect, vi } from "vitest";
import type { InjectOptions, LightMyRequestResponse } from "fastify";
import { ChannelId, ProjectId } from "@core/domain/index.js";
import type { ChannelRepository } from "@core/domain/repositories/ChannelRepository.js";
import { createMockPrismaModule, createStore, buildModelMock } from "./helpers/mockPrisma.js";
import { InMemoryAuditLogRepository } from "./helpers/InMemoryAuditLogRepository.js";
import type { ApiMetrics } from "../../src/metrics/apiMetrics.js";

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma, stores } = createMockPrismaModule();

// Channel routes use channel, publishLog, analytics models via repositories.
// Project store records need domain-mapper-compatible defaults.
const projectDefaults = {
  locale: "en",
  isInCrisisMode: false,
  crisisStartedAt: null,
  crisisReason: null,
  crisisModeHistory: [],
  deletedAt: null,
  channels: [],
  posts: [],
};
const channelDefaults = {
  handle: "",
  provider: "X",
  credentials: {},
  deletedAt: null,
};

// Replace project mock with one that has correct defaults
(mockPrisma.prisma as Record<string, unknown>).project = buildModelMock(
  stores.project,
  projectDefaults
);

const extraModels = {
  channel: buildModelMock(createStore(), channelDefaults),
  publishLog: buildModelMock(createStore()),
  analytics: buildModelMock(createStore()),
  post: buildModelMock(createStore()),
};
Object.assign(mockPrisma.prisma, extraModels);

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

vi.mock("../../src/auth/customerAuthMiddleware.js", async () => {
  const { createCustomerAuthMock } = await import("./helpers/mockAuthMiddleware.js");
  return createCustomerAuthMock();
});

vi.mock("../../src/admin/auth/adminAuthMiddleware.js", async () => {
  const { createAdminAuthMock } = await import("./helpers/mockAuthMiddleware.js");
  return createAdminAuthMock();
});

// Bluesky's sign-in is the one network call of the connect route: each case decides its answer.
const blueskyLogin = vi.hoisted(() => vi.fn());

vi.mock("@providers/bluesky", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return {
    ...original,
    BlueskyClient: class {
      constructor(private readonly credentials: { identifier: string; appPassword: string }) {}

      login() {
        return blueskyLogin(this.credentials);
      }
    },
  };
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
  return { logger: noopLogger, authLogger: noopLogger, createLogger: () => noopLogger };
});

// ---------------------------------------------------------------------------
// Dynamic imports after mocks
// ---------------------------------------------------------------------------

const Fastify = (await import("fastify")).default;
const fastifyCookie = (await import("@fastify/cookie")).default;
const { channelRoutes } = await import("../../src/channels/channelRoutes.js");
const { authRoutes } = await import("../../src/auth/authRoutes.js");
const { createRouteTestContainer } = await import("./helpers/testContainer.js");
const { TOKENS } = await import("../../src/infrastructure/container/types.js");
const { AuthService, setRedisInstance } = await import("../../src/auth/authService.js");
const { MfaService } = await import("../../src/admin/auth/MfaService.js");
const { PrismaAdminMfaUserRepository } =
  await import("../../src/infrastructure/adapters/PrismaAdminMfaUserRepository.js");
const { PrismaCustomerMfaUserRepository } =
  await import("../../src/infrastructure/adapters/PrismaCustomerMfaUserRepository.js");
const { PrismaAdminUserRepository } =
  await import("../../src/infrastructure/repositories/PrismaAdminUserRepository.js");
const { PrismaRoleRepository } =
  await import("../../src/infrastructure/repositories/PrismaRoleRepository.js");
const { PrismaAdminSessionRepository } =
  await import("../../src/infrastructure/repositories/PrismaAdminSessionRepository.js");

setRedisInstance(null as never);

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

const timestamp = Date.now();
const adminEmail = `channel-admin-${timestamp}@example.com`;
const testPassword = "TestPassword123";
const NONEXISTENT_UUID = "a0000000-0000-4000-8000-000000000000";

let app: import("fastify").FastifyInstance;
let testProjectId: string;
let testAccountId: string;
let createdChannelId: string;

async function createTestApp() {
  const localApp = Fastify({ logger: false });
  const container = createRouteTestContainer({ prisma: mockPrisma.prisma as never });

  // Wire up AuthService so auth routes work for hard-delete SUPER_ADMIN test
  const adminUserRepo = new PrismaAdminUserRepository(mockPrisma.prisma as never);
  const roleRepo = new PrismaRoleRepository(mockPrisma.prisma as never);
  const sessionRepo = new PrismaAdminSessionRepository(mockPrisma.prisma as never);
  const metrics = container.resolve<ApiMetrics>(TOKENS.ApiMetrics);
  const mfaSvc = new MfaService(
    new PrismaAdminMfaUserRepository(mockPrisma.prisma as never),
    new PrismaCustomerMfaUserRepository(mockPrisma.prisma as never),
    new InMemoryAuditLogRepository(),
    undefined,
    metrics
  );
  const authSvc = new AuthService(
    mockPrisma.prisma,
    adminUserRepo,
    mfaSvc,
    roleRepo,
    sessionRepo,
    new InMemoryAuditLogRepository(),
    metrics
  );
  container.registerInstance(TOKENS.AuthService, authSvc);

  localApp.decorate("container", container);
  await localApp.register(fastifyCookie);
  await localApp.register(authRoutes);
  await localApp.register(channelRoutes);
  await localApp.ready();
  return { app: localApp, authSvc, container };
}

/**
 * Builds a fake customer JWT for the channel-route tests. The mocked
 * requireClientAuth decodes payload without verifying signature, so any
 * well-formed three-segment token works as long as the payload carries
 * sub + accountId + roleName + permissions.
 */
function fakeCustomerToken(opts: { sub: string; accountId: string; roleName?: string }): string {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: opts.sub,
      accountId: opts.accountId,
      roleId: `role-${(opts.roleName ?? "OWNER").toLowerCase()}`,
      roleName: opts.roleName ?? "OWNER",
      permissions: ["channel:read", "channel:connect", "channel:disconnect", "channel:manage"],
      type: "customer",
    })
  ).toString("base64url");
  return `${header}.${payload}.signature`;
}

describe("channelRoutes", () => {
  let authSvc: InstanceType<typeof AuthService>;
  let customerToken: string;
  let channelRepo: ChannelRepository;

  beforeAll(async () => {
    const result = await createTestApp();
    app = result.app;
    authSvc = result.authSvc;
    channelRepo = result.container.resolve<ChannelRepository>(TOKENS.ChannelRepository);

    // Create account and project via mock prisma
    const account = await (mockPrisma.prisma.account as { create: Function }).create({
      data: {
        email: `account-channel-${timestamp}@example.com`,
        name: "Channel Test Account",
        subscription: "PRO",
        maxProjects: 5,
      },
    });
    testAccountId = account.id;

    const project = await (mockPrisma.prisma.project as { create: Function }).create({
      data: {
        accountId: testAccountId,
        name: `Channel Test Project ${timestamp}`,
        locale: "en",
      },
    });
    testProjectId = project.id;

    customerToken = fakeCustomerToken({
      sub: "test-customer-user-id",
      accountId: testAccountId,
      roleName: "OWNER",
    });

    // Register SUPER_ADMIN via AuthService
    await authSvc.registerAdmin(adminEmail, testPassword, "Channel Super Admin", "SUPER_ADMIN");
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * Wraps app.inject to attach a customer Bearer token by default. Tests can
   * override with their own headers (e.g. SUPER_ADMIN for hard-delete).
   */
  function injectCustomer(opts: InjectOptions): Promise<LightMyRequestResponse> {
    return app.inject({
      ...opts,
      headers: { authorization: `Bearer ${customerToken}`, ...opts.headers },
    });
  }

  /** Reads a channel's credentials back through the repository, decrypted from what was stored. */
  async function storedCredentials(channelId: string) {
    const found = await channelRepo.findById(ChannelId.fromStringUnsafe(channelId));
    if (!found.ok) throw found.error;
    return found.value.credentials;
  }

  // ── POST /channels ─────────────────────────────────────────────────────

  describe("POST /channels", () => {
    it("should create a channel successfully", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId, name: "@testhandle", platform: "X" },
      });

      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.id).toBeTruthy();
      expect(body.data.projectId).toBe(testProjectId);
      expect(body.data.name).toBe("@testhandle");
      expect(body.data.platform).toBe("X");
      expect(body.data.status).toBe("PENDING");
      createdChannelId = body.data.id;
    });

    it("should create a channel with credentials", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: {
          projectId: testProjectId,
          name: "@ighandle",
          platform: "INSTAGRAM",
          credentials: { accessToken: "test-token-123" },
        },
      });
      expect(res.statusCode).toBe(201);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.platform).toBe("INSTAGRAM");
    });

    it("stores an empty credentials object when the channel is created without credentials", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId, name: "@awaiting-oauth", platform: "X" },
      });
      expect(res.statusCode).toBe(201);
      expect(await storedCredentials(JSON.parse(res.body).data.id)).toEqual({});
    });

    it("answers 400 without echoing them when given credentials holding a key with no value", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: {
          projectId: testProjectId,
          name: "@missing-value",
          platform: "X",
          credentials: { accessToken: "s3cret-token", refreshToken: null },
        },
      });
      expect(res.statusCode).toBe(400);
      expect(res.body).not.toContain("s3cret-token");
    });

    it("should return 404 for non-existent project", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: NONEXISTENT_UUID, name: "@noproject", platform: "X" },
      });
      expect(res.statusCode).toBe(404);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(false);
    });

    it("should return 400 for invalid platform", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId, name: "@badplatform", platform: "SNAPCHAT" },
      });
      expect(res.statusCode).toBe(400);
    });

    it("answers TikTok with the body's validation answer and stores no channel, with or without credentials", async () => {
      const before = await channelRepo.findByProjectId(ProjectId.fromStringUnsafe(testProjectId));

      const bare = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId, name: "@tiktok-bare", platform: "TIKTOK" },
      });
      const withCredentials = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: {
          projectId: testProjectId,
          name: "@tiktok-with-credentials",
          platform: "TIKTOK",
          credentials: { accessToken: "value" },
        },
      });

      const after = await channelRepo.findByProjectId(ProjectId.fromStringUnsafe(testProjectId));
      for (const res of [bare, withCredentials]) {
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body)).toEqual({ ok: false, error: "Validation failed" });
      }
      expect(after).toHaveLength(before.length);
    });

    it("should return 400 for missing required fields", async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ── POST /channels/bluesky/connect ─────────────────────────────────────

  describe("POST /channels/bluesky/connect", () => {
    const APP_PASSWORD = "fake-test-only-pass";
    const ROTATED_APP_PASSWORD = "next-fake-test-pass";
    let blueskyProjectId: string;

    function createProjectOf(accountId: string, name: string): Promise<{ id: string }> {
      return (mockPrisma.prisma.project as { create: Function }).create({
        data: { accountId, name, locale: "en" },
      });
    }

    /** A Bluesky account signs in by an identifier (here an email) that is not its handle. */
    function blueskyAccount(name: string) {
      const handle = `${name}.bsky.social`;
      return {
        identifier: `${name}@brand.example`,
        handle,
        session: {
          accessJwt: "access-jwt",
          refreshJwt: "refresh-jwt",
          did: "did:plc:brand",
          handle,
        },
      };
    }

    function connect(payload: Record<string, unknown>): Promise<LightMyRequestResponse> {
      return injectCustomer({ method: "POST", url: "/channels/bluesky/connect", payload });
    }

    function blueskyChannelsIn(projectId: string): Promise<Array<Record<string, unknown>>> {
      return extraModels.channel.findMany({ where: { projectId, provider: "BLUESKY" } });
    }

    // A project of their own: the channels these cases store reach no other case's listing.
    beforeAll(async () => {
      blueskyProjectId = (await createProjectOf(testAccountId, "Bluesky connections")).id;
    });

    beforeEach(() => {
      blueskyLogin.mockReset();
    });

    // A store refusal a case programs and does not consume must not reach the next case.
    afterEach(() => {
      extraModels.channel.upsert.mockReset();
    });

    it("answers 401 without signing in to Bluesky when the request carries no session", async () => {
      const { identifier } = blueskyAccount("anonymous");
      const before = await blueskyChannelsIn(blueskyProjectId);

      const res = await app.inject({
        method: "POST",
        url: "/channels/bluesky/connect",
        payload: { projectId: blueskyProjectId, identifier, appPassword: APP_PASSWORD },
      });

      expect(res.statusCode).toBe(401);
      expect(blueskyLogin).not.toHaveBeenCalled();
      expect(await blueskyChannelsIn(blueskyProjectId)).toEqual(before);
    });

    it("answers 400 without signing in to Bluesky when the App Password is not in Bluesky's format", async () => {
      const { identifier } = blueskyAccount("format");
      const before = await blueskyChannelsIn(blueskyProjectId);

      const res = await connect({
        projectId: blueskyProjectId,
        identifier,
        appPassword: "my-account-password",
      });

      expect(res.statusCode).toBe(400);
      expect(res.body).not.toContain("my-account-password");
      expect(blueskyLogin).not.toHaveBeenCalled();
      expect(await blueskyChannelsIn(blueskyProjectId)).toEqual(before);
    });

    it("answers 404 for a project of another Organization, without signing in to Bluesky or storing a channel", async () => {
      const { identifier } = blueskyAccount("foreign");
      const otherAccount = await (mockPrisma.prisma.account as { create: Function }).create({
        data: {
          email: `account-bluesky-other-${timestamp}@example.com`,
          name: "Another Organization",
          subscription: "PRO",
          maxProjects: 5,
        },
      });
      const otherProject = await createProjectOf(otherAccount.id, "Another Organization's project");

      const res = await connect({
        projectId: otherProject.id,
        identifier,
        appPassword: APP_PASSWORD,
      });
      const unknownProject = await connect({
        projectId: NONEXISTENT_UUID,
        identifier,
        appPassword: APP_PASSWORD,
      });

      expect(res.statusCode).toBe(404);
      expect(res.body).toBe(unknownProject.body);
      expect(res.body).not.toContain(APP_PASSWORD);
      expect(blueskyLogin).not.toHaveBeenCalled();
      expect(await blueskyChannelsIn(otherProject.id)).toEqual([]);
    });

    it("answers 401 and stores no channel when Bluesky refuses the credentials", async () => {
      const { identifier } = blueskyAccount("refused");
      const before = await blueskyChannelsIn(blueskyProjectId);
      blueskyLogin.mockResolvedValue({ ok: false, error: "AUTH" });

      const res = await connect({
        projectId: blueskyProjectId,
        identifier,
        appPassword: APP_PASSWORD,
      });

      expect(res.statusCode).toBe(401);
      expect(res.body).not.toContain(APP_PASSWORD);
      expect(blueskyLogin).toHaveBeenCalledWith({ identifier, appPassword: APP_PASSWORD });
      expect(await blueskyChannelsIn(blueskyProjectId)).toEqual(before);
    });

    it("answers 500 without the App Password and stores no channel when the channel cannot be stored", async () => {
      const { identifier, session } = blueskyAccount("unstored");
      const before = await blueskyChannelsIn(blueskyProjectId);
      blueskyLogin.mockResolvedValue({ ok: true, value: session });
      extraModels.channel.upsert.mockRejectedValueOnce(
        new Error(`the store refused the row of ${identifier} (${APP_PASSWORD})`)
      );

      const res = await connect({
        projectId: blueskyProjectId,
        identifier,
        appPassword: APP_PASSWORD,
      });

      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain(APP_PASSWORD);
      expect(await blueskyChannelsIn(blueskyProjectId)).toEqual(before);
    });

    it("stores the App Password encrypted, on a channel of the project's Organization that carries Bluesky's handle, and answers 201 without it", async () => {
      const { identifier, handle, session } = blueskyAccount("brand");
      blueskyLogin.mockResolvedValue({ ok: true, value: session });

      const res = await connect({
        projectId: blueskyProjectId,
        identifier,
        appPassword: APP_PASSWORD,
      });

      expect(res.statusCode).toBe(201);
      expect(res.body).not.toContain(APP_PASSWORD);
      const body = JSON.parse(res.body);
      expect(body.data).toEqual({ channelId: body.data.channelId, handle, provider: "BLUESKY" });

      const stored = (await blueskyChannelsIn(blueskyProjectId)).filter(
        (channel) => channel.id === body.data.channelId
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        accountId: testAccountId,
        projectId: blueskyProjectId,
        handle,
        providerAccountId: identifier,
      });
      expect(JSON.stringify(stored[0])).not.toContain(APP_PASSWORD);
      expect(await storedCredentials(body.data.channelId)).toEqual({
        identifier,
        appPassword: APP_PASSWORD,
      });
    });

    it("keeps one channel of a handle and replaces its credentials when the handle connects again by another identifier", async () => {
      const { identifier, handle, session } = blueskyAccount("rotating");
      blueskyLogin.mockResolvedValue({ ok: true, value: session });
      const first = await connect({
        projectId: blueskyProjectId,
        identifier,
        appPassword: APP_PASSWORD,
      });

      const res = await connect({
        projectId: blueskyProjectId,
        identifier: handle,
        appPassword: ROTATED_APP_PASSWORD,
      });

      expect(res.statusCode).toBe(201);
      expect(res.body).not.toContain(ROTATED_APP_PASSWORD);
      const body = JSON.parse(res.body);
      expect(body.data.channelId).toBe(JSON.parse(first.body).data.channelId);
      const ofHandle = (await blueskyChannelsIn(blueskyProjectId)).filter(
        (channel) => channel.handle === handle
      );
      expect(ofHandle).toHaveLength(1);
      expect(await storedCredentials(body.data.channelId)).toEqual({
        identifier: handle,
        appPassword: ROTATED_APP_PASSWORD,
      });
    });
  });

  // ── GET /channels/:channelId ───────────────────────────────────────────

  describe("GET /channels/:channelId", () => {
    it("should return channel by ID", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: `/channels/${createdChannelId}`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.id).toBe(createdChannelId);
      expect(body.data.projectId).toBe(testProjectId);
    });

    it("should return 404 for non-existent channel", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: `/channels/${NONEXISTENT_UUID}`,
      });
      expect(res.statusCode).toBe(404);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(false);
    });

    it("should return 400 for invalid UUID format", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: "/channels/not-a-valid-uuid",
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ── GET /projects/:projectId/channels ─────────────────────────────────

  describe("GET /projects/:projectId/channels", () => {
    it("should list channels for a project", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: `/projects/${testProjectId}/channels`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(Array.isArray(body.data)).toBeTruthy();
      expect(body.data.length >= 1).toBeTruthy();
    });

    it("returns the rich DTO shape (UX fields populated)", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: `/projects/${testProjectId}/channels`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      const row = body.data[0];
      expect(row).toMatchObject({
        id: expect.any(String),
        projectId: testProjectId,
        projectName: expect.any(String),
        provider: expect.any(String),
        providerName: expect.any(String),
        handle: expect.any(String),
        accountName: null,
        profileImage: null,
        isPrimary: expect.any(Boolean),
        isConnected: expect.any(Boolean),
        needsReauth: expect.any(Boolean),
        connectedAt: expect.any(String),
        expiredAt: null,
        lastUsedAt: null,
        usage: { postsThisMonth: 0 },
      });
      // backward-compat fields the legacy mapper used
      expect(row.platform).toBe(row.provider);
      expect(typeof row.name).toBe("string");
    });

    it("should return 404 for non-existent project", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: `/projects/${NONEXISTENT_UUID}/channels`,
      });
      expect(res.statusCode).toBe(404);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(false);
    });

    it("should return 400 for invalid project UUID", async () => {
      const res = await injectCustomer({
        method: "GET",
        url: "/projects/not-a-uuid/channels",
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ── PUT /channels/:channelId ───────────────────────────────────────────

  describe("PUT /channels/:channelId", () => {
    it("should update channel name", async () => {
      const res = await injectCustomer({
        method: "PUT",
        url: `/channels/${createdChannelId}`,
        payload: { name: "@updated-handle" },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.name).toBe("@updated-handle");
    });

    it("stores valid provider-shaped credentials whole, replacing the previous ones", async () => {
      const credentials = {
        accessToken: "new-token-456",
        refreshToken: "refresh-456",
        expiresIn: 3600,
        scope: ["tweet.write", "offline.access"],
      };
      const res = await injectCustomer({
        method: "PUT",
        url: `/channels/${createdChannelId}`,
        payload: { credentials },
      });
      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body).ok).toBe(true);
      expect(await storedCredentials(createdChannelId)).toEqual(credentials);
    });

    it.each([
      { shape: "an empty credentials object", credentials: {} },
      { shape: "credentials holding a blank value", credentials: { accessToken: " " } },
      { shape: "credentials holding a key with no value", credentials: { accessToken: null } },
    ])(
      "answers 400 and keeps the stored credentials when given $shape",
      async ({ credentials }) => {
        const before = await storedCredentials(createdChannelId);
        const res = await injectCustomer({
          method: "PUT",
          url: `/channels/${createdChannelId}`,
          payload: { credentials },
        });
        expect(res.statusCode).toBe(400);
        expect(await storedCredentials(createdChannelId)).toEqual(before);
      }
    );

    it("should return 404 for non-existent channel", async () => {
      const res = await injectCustomer({
        method: "PUT",
        url: `/channels/${NONEXISTENT_UUID}`,
        payload: { name: "@ghost" },
      });
      expect(res.statusCode).toBe(404);
    });

    it("should return 400 for name exceeding max length", async () => {
      const res = await injectCustomer({
        method: "PUT",
        url: `/channels/${createdChannelId}`,
        payload: { name: "x".repeat(257) },
      });
      expect(res.statusCode).toBe(400);
    });
  });

  // ── DELETE /channels/:channelId ────────────────────────────────────────

  // ── PATCH /channels/:channelId/set-primary ────────────────────────────

  describe("PATCH /channels/:channelId/set-primary", () => {
    let primaryChannelA: string;
    let primaryChannelB: string;

    beforeAll(async () => {
      // Two channels for the same provider in the same project — A then B.
      const a = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: {
          projectId: testProjectId,
          name: "@primary-a",
          platform: "FACEBOOK",
          credentials: { accessToken: "tok-a" },
        },
      });
      primaryChannelA = JSON.parse(a.body).data.id;

      const b = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: {
          projectId: testProjectId,
          name: "@primary-b",
          platform: "FACEBOOK",
          credentials: { accessToken: "tok-b" },
        },
      });
      primaryChannelB = JSON.parse(b.body).data.id;
    });

    it("promotes channel A to primary", async () => {
      const res = await injectCustomer({
        method: "PATCH",
        url: `/channels/${primaryChannelA}/set-primary`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.id).toBe(primaryChannelA);
      expect(body.data.isPrimary).toBe(true);
    });

    it("swaps primary from A to B", async () => {
      const res = await injectCustomer({
        method: "PATCH",
        url: `/channels/${primaryChannelB}/set-primary`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.data.id).toBe(primaryChannelB);
      expect(body.data.isPrimary).toBe(true);
    });

    it("is idempotent when channel is already primary", async () => {
      const res = await injectCustomer({
        method: "PATCH",
        url: `/channels/${primaryChannelB}/set-primary`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.data.isPrimary).toBe(true);
    });

    it("returns 404 for non-existent channel", async () => {
      const res = await injectCustomer({
        method: "PATCH",
        url: `/channels/${NONEXISTENT_UUID}/set-primary`,
      });
      expect(res.statusCode).toBe(404);
    });

    it("returns 400 for invalid channel id", async () => {
      const res = await injectCustomer({
        method: "PATCH",
        url: `/channels/not-a-uuid/set-primary`,
      });
      expect(res.statusCode).toBe(400);
    });
  });

  describe("DELETE /channels/:channelId", () => {
    let softDeleteChannelId: string;

    beforeAll(async () => {
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId, name: "@tobe-softdeleted", platform: "FACEBOOK" },
      });
      const body = JSON.parse(res.body);
      softDeleteChannelId = body.data.id;
    });

    it("should soft-delete channel and return deleted: true", async () => {
      const res = await injectCustomer({
        method: "DELETE",
        url: `/channels/${softDeleteChannelId}`,
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.deleted).toBe(true);
    });

    it("should return 404 for non-existent channel", async () => {
      const res = await injectCustomer({
        method: "DELETE",
        url: `/channels/${NONEXISTENT_UUID}`,
      });
      expect(res.statusCode).toBe(404);
    });
  });

  // ── DELETE /channels/:channelId/hard ──────────────────────────────────

  describe("DELETE /channels/:channelId/hard (SUPER_ADMIN only)", () => {
    let hardDeleteChannelId: string;
    let superAdminToken: string;

    beforeAll(async () => {
      // Login as SUPER_ADMIN
      const loginRes = await injectCustomer({
        method: "POST",
        url: "/auth/login",
        payload: { email: adminEmail, password: testPassword },
      });
      const loginBody = JSON.parse(loginRes.body);
      superAdminToken = loginBody.data?.accessToken ?? "";

      // Create a channel to hard-delete
      const res = await injectCustomer({
        method: "POST",
        url: "/channels",
        payload: { projectId: testProjectId, name: "@tobe-harddeleted", platform: "YOUTUBE" },
      });
      const body = JSON.parse(res.body);
      hardDeleteChannelId = body.data.id;
    });

    it("should return 401 without auth token", async () => {
      // Hard-delete is admin-protected; use raw inject (no customer token).
      const res = await app.inject({
        method: "DELETE",
        url: `/channels/${hardDeleteChannelId}/hard`,
      });
      expect(res.statusCode).toBe(401);
    });

    it("should hard-delete channel with SUPER_ADMIN token", async () => {
      const res = await injectCustomer({
        method: "DELETE",
        url: `/channels/${hardDeleteChannelId}/hard`,
        headers: { authorization: `Bearer ${superAdminToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.ok).toBe(true);
      expect(body.data.deleted).toBe(true);
    });
  });
});
