/**
 * @file authServiceSession.test.ts
 * @description Unit tests for AuthServiceSession.verifyAccessToken: which access tokens yield
 *              the administrator's principal, and the error code of every refusal. Runs over
 *              in-memory mocked Prisma stores; JWT signing and verification run as in
 *              production, with the secrets of the test environment the core reads.
 * @layer infrastructure
 */

import { randomUUID } from "crypto";
import { describe, it, beforeEach, afterEach, expect, vi } from "vitest";
import jwt from "jsonwebtoken";
import { err, ok } from "@shared/types";
import type { AdminRoleKind, AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";
import type {
  AuthTokens,
  AuthenticatedUser,
  SessionFingerprint,
  TokenPayload,
} from "../../../src/auth/authTypes.js";
import { createMockPrismaModule } from "../helpers/mockPrisma.js";
import { InMemoryAuditLogRepository } from "../helpers/InMemoryAuditLogRepository.js";

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma, stores } = createMockPrismaModule();

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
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
// Import SUT after mocks are in place
// ---------------------------------------------------------------------------

const { AuthServiceCore } = await import("../../../src/auth/authServiceCore.js");
const { AuthServiceSession } = await import("../../../src/auth/authServiceSession.js");
const { setRedisInstance } = await import("../../../src/auth/redisSessionHelpers.js");
const { MfaService } = await import("../../../src/admin/auth/MfaService.js");
const { PrismaAdminMfaUserRepository } =
  await import("../../../src/infrastructure/adapters/PrismaAdminMfaUserRepository.js");
const { PrismaCustomerMfaUserRepository } =
  await import("../../../src/infrastructure/adapters/PrismaCustomerMfaUserRepository.js");
const { PrismaAdminUserRepository } =
  await import("../../../src/infrastructure/repositories/PrismaAdminUserRepository.js");
const { PrismaRoleRepository } =
  await import("../../../src/infrastructure/repositories/PrismaRoleRepository.js");
const { PrismaAdminSessionRepository } =
  await import("../../../src/infrastructure/repositories/PrismaAdminSessionRepository.js");

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const MALFORMED_TOKEN = "invalid.token.here";
const FOREIGN_SIGNING_SECRET = "a-signing-secret-this-service-does-not-hold";
const FOREIGN_AUDIENCE = "another-service-clients";
const LAPSED_SESSION_EXPIRY = new Date(0);

function makeAdminUser(overrides: Partial<AdminUserDto> = {}): AdminUserDto {
  const id = randomUUID();
  return {
    id,
    email: `session-admin-${id}@example.com`,
    name: "Session Test Admin",
    role: "ADMIN",
    isActive: true,
    emailVerified: true,
    lastLoginAt: null,
    mfaEnabled: false,
    passwordHashAlgo: "argon2id",
    passwordChangedAt: new Date(),
    mustChangePassword: false,
    failedLoginAttempts: 0,
    lockedUntil: null,
    lockReason: null,
    maxConcurrentSessions: 5,
    timezone: null,
    locale: null,
    department: null,
    team: null,
    avatarUrl: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

function makeFingerprint(overrides: Partial<SessionFingerprint> = {}): SessionFingerprint {
  return {
    userAgent: "Mozilla/5.0 Session Test",
    ipAddress: "192.168.1.100",
    ...overrides,
  };
}

/** The identity a signed-in caller receives: every field but credential material. */
function principalOf(user: AdminUserDto): AuthenticatedUser {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    lastLoginAt: user.lastLoginAt,
    mfaEnabled: user.mfaEnabled,
  };
}

function roleIdNamed(name: AdminRoleKind): string {
  const role = stores.role.all().find((r) => r.name === name);
  if (!role) throw new Error(`no seeded role is named ${name}`);
  return String(role.id);
}

/** Stores the administrator the way the schema holds it: the role by id, not by name. */
function seedAdminUser(user: AdminUserDto): void {
  const { role, ...row } = user;
  stores.adminUser.add({ ...row, roleId: roleIdNamed(role) });
}

interface OpenSession {
  user: AdminUserDto;
  tokens: AuthTokens;
  sessionId: string;
}

function claimsOf(opened: OpenSession): TokenPayload {
  return {
    userId: opened.user.id,
    email: opened.user.email,
    role: opened.user.role,
    sessionId: opened.sessionId,
  };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("AuthServiceSession.verifyAccessToken", () => {
  let core: InstanceType<typeof AuthServiceCore>;
  let session: InstanceType<typeof AuthServiceSession>;

  /** Opens a session through the path a login takes, so the token pair is the one it mints. */
  async function openSession(overrides: Partial<AdminUserDto> = {}): Promise<OpenSession> {
    const user = makeAdminUser(overrides);
    seedAdminUser(user);
    const tokens = await core.createSession(user, makeFingerprint());
    if (tokens.sessionId === undefined) throw new Error("createSession returned no session id");
    return { user, tokens, sessionId: tokens.sessionId };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    stores.adminUser.clear();
    stores.adminSession.clear();
    stores.auditLog.clear();

    const auditLog = new InMemoryAuditLogRepository();
    const mfaService = new MfaService(
      new PrismaAdminMfaUserRepository(mockPrisma.prisma as never),
      new PrismaCustomerMfaUserRepository(mockPrisma.prisma as never),
      auditLog
    );
    core = new AuthServiceCore(
      new PrismaAdminUserRepository(mockPrisma.prisma as never),
      mfaService,
      new PrismaRoleRepository(mockPrisma.prisma as never),
      new PrismaAdminSessionRepository(mockPrisma.prisma as never),
      auditLog
    );
    session = new AuthServiceSession(mockPrisma.prisma as never, core);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the administrator's principal when the access token is valid and its session active", async () => {
    const opened = await openSession();

    const result = await session.verifyAccessToken(opened.tokens.accessToken);

    expect(result).toEqual(ok(principalOf(opened.user)));
  });

  it("returns INVALID_TOKEN when the token is not a well-formed JWT", async () => {
    await openSession();

    const result = await session.verifyAccessToken(MALFORMED_TOKEN);

    expect(result).toEqual(err("INVALID_TOKEN"));
  });

  it("returns INVALID_TOKEN when the token was signed with another secret", async () => {
    const opened = await openSession();
    const forged = jwt.sign(claimsOf(opened), FOREIGN_SIGNING_SECRET, {
      expiresIn: core.accessTokenTtl,
    });

    const result = await session.verifyAccessToken(forged);

    expect(result).toEqual(err("INVALID_TOKEN"));
  });

  it("returns INVALID_TOKEN when the access token has outlived its lifetime", async () => {
    const opened = await openSession();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + (core.accessTokenTtl + 1) * 1000);

    const result = await session.verifyAccessToken(opened.tokens.accessToken);

    expect(result).toEqual(err("INVALID_TOKEN"));
  });

  it("returns INVALID_TOKEN when a refresh token is presented as an access token", async () => {
    const opened = await openSession();

    const result = await session.verifyAccessToken(opened.tokens.refreshToken);

    expect(result).toEqual(err("INVALID_TOKEN"));
  });

  it("returns SESSION_EXPIRED when the token's session was revoked", async () => {
    const opened = await openSession();
    stores.adminSession.update(opened.sessionId, { isActive: false, revokedAt: new Date() });

    const result = await session.verifyAccessToken(opened.tokens.accessToken);

    expect(result).toEqual(err("SESSION_EXPIRED"));
  });

  it("returns SESSION_EXPIRED when the token's session no longer exists", async () => {
    const opened = await openSession();
    stores.adminSession.remove(opened.sessionId);

    const result = await session.verifyAccessToken(opened.tokens.accessToken);

    expect(result).toEqual(err("SESSION_EXPIRED"));
  });

  it("returns SESSION_EXPIRED when the token's session has passed its expiry", async () => {
    const opened = await openSession();
    stores.adminSession.update(opened.sessionId, { expiresAt: LAPSED_SESSION_EXPIRY });

    const result = await session.verifyAccessToken(opened.tokens.accessToken);

    expect(result).toEqual(err("SESSION_EXPIRED"));
  });

  it("returns SESSION_EXPIRED when the token's session was logged out", async () => {
    const opened = await openSession();
    await session.logout(opened.tokens.refreshToken);

    const result = await session.verifyAccessToken(opened.tokens.accessToken);

    expect(result).toEqual(err("SESSION_EXPIRED"));
  });

  // Issuer and audience are verified only while Redis is configured. The double is put in
  // place after the session opens: it answers the blacklist read and nothing else, and
  // opening a session under Redis would also write the device fingerprint.
  describe("with Redis configured", () => {
    function configureRedisWithEmptyBlacklist(): void {
      setRedisInstance({ get: vi.fn(async () => null) } as never);
    }

    afterEach(() => {
      setRedisInstance(null as never);
    });

    it("returns the principal when the token names this service's issuer and audience", async () => {
      const opened = await openSession();
      const token = jwt.sign(claimsOf(opened), core.jwtSecret, {
        expiresIn: core.accessTokenTtl,
        issuer: core.issuer,
        audience: core.audience,
      });
      configureRedisWithEmptyBlacklist();

      const result = await session.verifyAccessToken(token);

      expect(result).toEqual(ok(principalOf(opened.user)));
    });

    it("returns INVALID_TOKEN when the token names another audience", async () => {
      const opened = await openSession();
      const token = jwt.sign(claimsOf(opened), core.jwtSecret, {
        expiresIn: core.accessTokenTtl,
        issuer: core.issuer,
        audience: FOREIGN_AUDIENCE,
      });
      configureRedisWithEmptyBlacklist();

      const result = await session.verifyAccessToken(token);

      expect(result).toEqual(err("INVALID_TOKEN"));
    });
  });
});
