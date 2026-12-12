/**
 * @file authService.test.ts
 * @description Unit tests for AuthService. Uses in-memory mocked Prisma stores
 *              so no real database connection is required. Real argon2, JWT, and
 *              otplib are used for correct crypto behavior.
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect, vi } from "vitest";
import jwt from "jsonwebtoken";
import { err, ok } from "@shared/types";
import { MFA_SUBJECT_TYPE } from "@ports/core";
import type { AuthTokens } from "../../src/auth/authTypes.js";
import type { ApiMetrics } from "../../src/metrics/apiMetrics.js";
import { createMockPrismaModule } from "./helpers/mockPrisma.js";
import { InMemoryAuditLogRepository } from "./helpers/InMemoryAuditLogRepository.js";

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma, stores } = createMockPrismaModule();

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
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

const { AuthService, setRedisInstance } = await import("../../src/auth/authService.js");
const { AuthServiceCore } = await import("../../src/auth/authServiceCore.js");
const { hashRefreshToken } = await import("../../src/auth/refreshTokenHash.js");
const { MfaService } = await import("../../src/admin/auth/MfaService.js");
const { PrismaAdminMfaUserRepository } =
  await import("../../src/infrastructure/adapters/PrismaAdminMfaUserRepository.js");
const { PrismaAdminUserRepository } =
  await import("../../src/infrastructure/repositories/PrismaAdminUserRepository.js");
const { PrismaRoleRepository } =
  await import("../../src/infrastructure/repositories/PrismaRoleRepository.js");
const { PrismaAdminSessionRepository } =
  await import("../../src/infrastructure/repositories/PrismaAdminSessionRepository.js");

// ---------------------------------------------------------------------------
// Test data
// ---------------------------------------------------------------------------

const testPassword = "SecurePassword123!";
const testName = "Test Auth User";

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("AuthService", () => {
  let authService: InstanceType<typeof AuthService>;
  let mfaService: InstanceType<typeof MfaService>;
  // Captured rather than constructed inline: the rotation cases below read the rows back
  // to prove a refused rotation is AUDITED, not silently dropped.
  let auditLog: InMemoryAuditLogRepository;
  // The replay counter the rotation increments. Captured so a case can assert the
  // alarm FIRED (or, for a benign revocation, that it did not) rather than only
  // that the caller was refused — the two refusals share one caller-visible code.
  let securityThreatsInc: ReturnType<typeof vi.fn>;
  let testEmail: string;
  let testUserId: string;
  let accessToken: string;
  let refreshToken: string;

  beforeEach(() => {
    // Reset all stores
    stores.adminUser.clear();
    stores.adminSession.clear();
    stores.auditLog.clear();

    // Generate unique email per test run
    testEmail = `test-auth-${Date.now()}@example.com`;
    testUserId = "";
    accessToken = "";
    refreshToken = "";

    // Ensure no Redis so tests stay pure unit tests
    setRedisInstance(null as unknown as import("ioredis").default);

    // Create fresh service instances with mocked prisma
    const adminUserRepo = new PrismaAdminUserRepository(mockPrisma.prisma as never);
    const roleRepo = new PrismaRoleRepository(mockPrisma.prisma as never);
    const sessionRepo = new PrismaAdminSessionRepository(mockPrisma.prisma as never);
    // Unified MFA service over the admin adapter. Both subject repos point at the
    // same admin adapter (mirroring the composition root until the dedicated
    // customer adapter lands), backed by the single mock Prisma store the rest
    // of the suite reads from.
    const adminMfaRepo = new PrismaAdminMfaUserRepository(mockPrisma.prisma as never);
    mfaService = new MfaService(adminMfaRepo, adminMfaRepo, new InMemoryAuditLogRepository());
    auditLog = new InMemoryAuditLogRepository();
    securityThreatsInc = vi.fn();
    // Shaped like the live collector the composition root injects
    // (`metrics.metrics.securityThreats.inc`), per the MfaService precedent.
    const metrics = {
      metrics: { securityThreats: { inc: securityThreatsInc } },
    } as unknown as ApiMetrics;
    authService = new AuthService(
      mockPrisma.prisma,
      adminUserRepo,
      mfaService,
      roleRepo,
      sessionRepo,
      auditLog,
      metrics
    );
  });

  describe("Registration", () => {
    it("should register new admin successfully", async () => {
      const result = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.email).toBe(testEmail.toLowerCase());
        expect(result.value.role).toBe("ADMIN");
        expect(result.value.isActive).toBe(true);
        expect(result.value.mfaEnabled).toBe(false);
        testUserId = result.value.id;
      }
    });

    it("should reject duplicate email", async () => {
      await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      const result = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("EMAIL_EXISTS");
      }
    });

    it("should reject weak password", async () => {
      const result = await authService.registerAdmin(
        `weak-${Date.now()}@example.com`,
        "weak",
        testName,
        "ADMIN"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("VALIDATION_ERROR");
      }
    });

    it("should reject empty email", async () => {
      const result = await authService.registerAdmin("", testPassword, testName, "ADMIN");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("VALIDATION_ERROR");
      }
    });

    it("should reject empty name", async () => {
      const result = await authService.registerAdmin(
        `empty-${Date.now()}@example.com`,
        testPassword,
        "",
        "ADMIN"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("VALIDATION_ERROR");
      }
    });
  });

  describe("Login", () => {
    beforeEach(async () => {
      const reg = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      if (reg.ok) testUserId = reg.value.id;
    });

    it("should login with valid credentials", async () => {
      const result = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.user.email).toBe(testEmail.toLowerCase());
        expect(result.value.tokens.accessToken.length > 0).toBeTruthy();
        expect(result.value.tokens.refreshToken.length > 0).toBeTruthy();
        expect(result.value.tokens.sessionId).toBeTruthy();
        accessToken = result.value.tokens.accessToken;
        refreshToken = result.value.tokens.refreshToken;
      }
    });

    it("should reject invalid password", async () => {
      const result = await authService.login(
        { email: testEmail, password: "WrongPassword123!" },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("INVALID_CREDENTIALS");
      }
    });

    it("should reject non-existent user", async () => {
      const result = await authService.login(
        { email: `nonexistent-${Date.now()}@example.com`, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("INVALID_CREDENTIALS");
      }
    });

    it("should reject inactive user", async () => {
      // Deactivate user via store
      const user = stores.adminUser.all().find((u) => u.email === testEmail.toLowerCase());
      if (user) {
        stores.adminUser.update(user.id as string, { isActive: false });
      }

      const result = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("USER_INACTIVE");
      }

      // Reactivate user
      if (user) {
        stores.adminUser.update(user.id as string, { isActive: true });
      }
    });

    it("refuses an administrator who must change the password with PASSWORD_CHANGE_REQUIRED, opening no session and recording only the refusal", async () => {
      stores.adminUser.update(testUserId, { mustChangePassword: true });
      const auditRowsBefore = auditLog.rows.length;

      const result = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result).toEqual(err("PASSWORD_CHANGE_REQUIRED"));
      expect(stores.adminSession.all()).toEqual([]);
      const stored = stores.adminUser.all().find((u) => u.id === testUserId);
      expect(stored?.lastLoginAt).toBeNull();
      expect(auditLog.rows.slice(auditRowsBefore)).toEqual([
        {
          id: expect.any(String),
          userId: testUserId,
          customerUserId: null,
          actorType: "ADMIN",
          accountId: null,
          action: "USER_LOGIN",
          resource: null,
          resourceId: null,
          details: {
            email: testEmail.toLowerCase(),
            reason: "PASSWORD_CHANGE_REQUIRED",
            category: "AUTHENTICATION",
            severity: "HIGH",
          },
          ipAddress: "192.168.1.100",
          userAgent: "Mozilla/5.0 Test",
          success: false,
          error: "PASSWORD_CHANGE_REQUIRED",
          createdAt: expect.any(Date),
        },
      ]);
    });

    it("answers a wrong password with INVALID_CREDENTIALS for an administrator who must change the password", async () => {
      stores.adminUser.update(testUserId, { mustChangePassword: true });

      const result = await authService.login(
        { email: testEmail, password: "WrongPassword123!" },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result).toEqual(err("INVALID_CREDENTIALS"));
      expect(stores.adminSession.all()).toEqual([]);
    });

    it("asks a marked administrator with a second factor for the code, without saying the password must be changed", async () => {
      stores.adminUser.update(testUserId, { mustChangePassword: true, mfaEnabled: true });

      const result = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result).toEqual(ok({ mfaRequired: true, userId: testUserId }));
      expect(stores.adminSession.all()).toEqual([]);
    });

    it("answers USER_INACTIVE, not PASSWORD_CHANGE_REQUIRED, for a deactivated administrator who must change the password", async () => {
      stores.adminUser.update(testUserId, { mustChangePassword: true, isActive: false });

      const result = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0 Test"
      );

      expect(result).toEqual(err("USER_INACTIVE"));
      expect(stores.adminSession.all()).toEqual([]);
    });

    describe("when Redis refuses a command", () => {
      // With Redis bound, a refused sign-in awaits no Redis command, and a sign-in that passed
      // its checks awaits four: the session count, the session's fingerprint and the two writes
      // that track the session.

      const REDIS_ANSWERS: Record<string, unknown> = {
        get: null,
        setex: "OK",
        del: 1,
        sadd: 1,
        expire: 1,
        scard: 0,
      };

      /** A Redis double whose named commands reject and whose other commands resolve. */
      const bindRedisRefusing = (refused: readonly string[]): void => {
        const double = Object.fromEntries(
          Object.entries(REDIS_ANSWERS).map(([command, answer]) => [
            command,
            vi.fn(async () => {
              if (refused.includes(command)) throw new Error(`redis refused ${command}`);
              return answer;
            }),
          ])
        );
        setRedisInstance(double as unknown as import("ioredis").default);
      };

      it.each([
        {
          name: "an unknown address",
          arrange: () => ({ email: `unknown-${testEmail}`, password: testPassword }),
          error: "INVALID_CREDENTIALS" as const,
          reason: "USER_NOT_FOUND",
          actorType: "SYSTEM",
        },
        {
          name: "a wrong password",
          arrange: () => ({ email: testEmail, password: "WrongPassword123!" }),
          error: "INVALID_CREDENTIALS" as const,
          reason: "INVALID_PASSWORD",
          actorType: "ADMIN",
        },
        {
          name: "a deactivated administrator",
          arrange: () => {
            stores.adminUser.update(testUserId, { isActive: false });
            return { email: testEmail, password: testPassword };
          },
          error: "USER_INACTIVE" as const,
          reason: "USER_INACTIVE",
          actorType: "ADMIN",
        },
      ])(
        "answers $name with its refusal and its audit row when every Redis command rejects",
        async ({ arrange, error, reason, actorType }) => {
          const credentials = arrange();
          bindRedisRefusing(Object.keys(REDIS_ANSWERS));
          const auditRowsBefore = auditLog.rows.length;

          const result = await authService.login(credentials, "192.168.1.100", "Mozilla/5.0 Test");

          expect(result).toEqual(err(error));
          expect(auditLog.rows.slice(auditRowsBefore)).toEqual([
            expect.objectContaining({
              actorType,
              userId: actorType === "ADMIN" ? testUserId : null,
              action: "USER_LOGIN",
              details: expect.objectContaining({
                email: credentials.email,
                reason,
                fingerprint: expect.any(String),
              }),
            }),
          ]);
          expect(stores.adminSession.all()).toEqual([]);
        }
      );

      it.each([
        { command: "scard", sessionRows: 0 },
        { command: "setex", sessionRows: 1 },
        { command: "sadd", sessionRows: 1 },
        { command: "expire", sessionRows: 1 },
      ])(
        "answers DATABASE_ERROR with no audit row and $sessionRows session row when $command rejects in a sign-in that passed its checks",
        async ({ command, sessionRows }) => {
          bindRedisRefusing([command]);
          const auditRowsBefore = auditLog.rows.length;

          const result = await authService.login(
            { email: testEmail, password: testPassword },
            "192.168.1.100",
            "Mozilla/5.0 Test"
          );

          expect(result).toEqual(err("DATABASE_ERROR"));
          expect(auditLog.rows.slice(auditRowsBefore)).toEqual([]);
          expect(stores.adminSession.all()).toHaveLength(sessionRows);
        }
      );
    });
  });

  describe("Token Verification", () => {
    beforeEach(async () => {
      const reg = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      if (reg.ok) testUserId = reg.value.id;

      const login = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0"
      );
      if (login.ok) {
        accessToken = login.value.tokens.accessToken;
        refreshToken = login.value.tokens.refreshToken;
      }
    });

    it("should verify valid access token", async () => {
      const result = await authService.verifyAccessToken(accessToken);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.id).toBe(testUserId);
      }
    });

    it("should reject invalid token", async () => {
      const result = await authService.verifyAccessToken("invalid.token.here");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("INVALID_TOKEN");
      }
    });

    it("should reject token from revoked session", async () => {
      const sessions = stores.adminSession
        .all()
        .filter((s) => s.userId === testUserId && s.isActive === true);

      expect(sessions).toHaveLength(1);
      const sessionId = sessions[0]!.id as string;
      stores.adminSession.update(sessionId, { isActive: false });

      const result = await authService.verifyAccessToken(accessToken);

      expect(result).toEqual({ ok: false, error: "SESSION_EXPIRED" });

      // Reactivate session
      stores.adminSession.update(sessionId, { isActive: true });
    });
  });

  describe("Token Refresh", () => {
    beforeEach(async () => {
      const reg = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      if (reg.ok) testUserId = reg.value.id;

      const login = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0"
      );
      if (login.ok) {
        accessToken = login.value.tokens.accessToken;
        refreshToken = login.value.tokens.refreshToken;
      }
    });

    it("should refresh tokens successfully", async () => {
      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.accessToken.length > 0).toBeTruthy();
        expect(result.value.refreshToken.length > 0).toBeTruthy();
        // Redis is absent here, so the per-mint id is the only thing separating this token
        // from the one it replaces — and the login above happened in the same second.
        expect(result.value.refreshToken).not.toBe(refreshToken);
        accessToken = result.value.accessToken;
        refreshToken = result.value.refreshToken;
      }
    });

    it("should reject invalid refresh token", async () => {
      const result = await authService.refreshTokens("invalid.refresh.token", "192.168.1.100");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("INVALID_TOKEN");
      }
    });
  });

  describe("Refresh Token Rotation", () => {
    // The stored refresh-token hash is a single-use credential, so rotating it is a
    // compare-and-swap on the hash being replaced: a token another caller has already
    // rotated must mint no second pair. Redis stays absent unless a case installs a
    // double, which is the deployment shape where the row is the only thing able to
    // refuse a replay.

    /** Mirrors the production key prefix, which is module-private to the Redis helpers. */
    const TOKEN_BLACKLIST_PREFIX = "auth:blacklist:";

    /** The exact label set the rotation's replay alarm carries. */
    const REPLAY_THREAT_LABELS = {
      threat_type: "admin_refresh_token_replay",
      endpoint: "admin_auth_refresh",
    } as const;

    let sessionId: string;

    const loginFresh = async (): Promise<void> => {
      const reg = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      expect(reg.ok).toBe(true);
      if (reg.ok) testUserId = reg.value.id;

      const login = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0"
      );
      expect(login.ok).toBe(true);
      if (login.ok && "user" in login.value) {
        refreshToken = login.value.tokens.refreshToken;
        sessionId = login.value.tokens.sessionId;
      }
    };

    const sessionRow = (): Record<string, unknown> => {
      const row = stores.adminSession.all().find((s) => s.id === sessionId);
      expect(row).toBeTruthy();
      return row as Record<string, unknown>;
    };

    /**
     * A concurrent writer landing BETWEEN the deciding read and the claim: the read
     * resolves against the row as it stood, and only then is the stored row moved. It is
     * the interleaving an attacker gets for free, expressed without timing.
     */
    const concurrentWriteAfterRead = (mutation: Record<string, unknown>): void => {
      const findUnique = mockPrisma.prisma.adminSession.findUnique as unknown as {
        getMockImplementation: () => ((args: unknown) => Promise<unknown>) | undefined;
        mockImplementationOnce: (fn: (args: unknown) => Promise<unknown>) => unknown;
      };
      const read = findUnique.getMockImplementation();
      findUnique.mockImplementationOnce(async (args: unknown) => {
        const row = await read?.(args);
        stores.adminSession.update(sessionId, mutation);
        return row;
      });
    };

    /** Records only what the ordering cases need: which keys were written, in order. */
    const makeRecordingRedis = (
      events: string[]
    ): Record<string, (...args: never[]) => Promise<unknown>> => ({
      get: vi.fn(async () => null),
      setex: vi.fn(async (key: string) => {
        if (key.startsWith(TOKEN_BLACKLIST_PREFIX)) events.push("blacklist");
        return "OK";
      }),
      del: vi.fn(async () => 1),
      sadd: vi.fn(async () => 1),
      expire: vi.fn(async () => 1),
      scard: vi.fn(async () => 0),
    });

    it("stores the hash of the newly issued refresh token", async () => {
      await loginFresh();
      const presentedHash = hashRefreshToken(refreshToken);
      expect(sessionRow().refreshTokenHash).toBe(presentedHash);

      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(sessionRow().refreshTokenHash).toBe(hashRefreshToken(result.value.refreshToken));
      expect(sessionRow().refreshTokenHash).not.toBe(presentedHash);
    });

    it("refuses a token already rotated by a concurrent caller, and leaves that hash alone", async () => {
      await loginFresh();
      const rotatedByRacer = "rotated-by-a-concurrent-caller";
      concurrentWriteAfterRead({ refreshTokenHash: rotatedByRacer });

      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toBe("TOKEN_BLACKLISTED");
      expect(sessionRow().refreshTokenHash).toBe(rotatedByRacer);
      const replayed = auditLog.rows.filter(
        (row) => (row.details as Record<string, unknown>).reason === "ROTATED_TOKEN_REPLAYED"
      );
      expect(replayed).toHaveLength(1);
      expect((replayed[0]?.details as Record<string, unknown>).severity).toBe("HIGH");
      expect(securityThreatsInc).toHaveBeenCalledWith(REPLAY_THREAT_LABELS);
      expect(securityThreatsInc).toHaveBeenCalledTimes(1);
    });

    it("refuses a token whose session was deactivated between the read and the claim", async () => {
      await loginFresh();
      concurrentWriteAfterRead({ isActive: false });

      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toBe("TOKEN_BLACKLISTED");
      expect(sessionRow().refreshTokenHash).toBe(hashRefreshToken(refreshToken));
      expect(sessionRow().isActive).toBe(false);
    });

    it("audits a revocation landing mid-flight as a revocation, and raises no replay alarm", async () => {
      // A logout or an admin revocation committing between the deciding read and the
      // claim refuses the caller for a reason that is not an attack. Reporting it as
      // ROTATED_TOKEN_REPLAYED would put a HIGH row and a threat counter increment on
      // an ordinary sign-out — the noise that teaches an operator to ignore the alarm.
      await loginFresh();
      concurrentWriteAfterRead({ isActive: false });

      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(false);
      if (result.ok) return;
      // The caller-visible refusal is deliberately IDENTICAL to the replay refusal:
      // the disambiguation is for the operator, never an oracle for the caller.
      expect(result.error).toBe("TOKEN_BLACKLISTED");
      const reasons = auditLog.rows.map((row) => (row.details as Record<string, unknown>).reason);
      expect(reasons).not.toContain("ROTATED_TOKEN_REPLAYED");
      const revoked = auditLog.rows.filter(
        (row) => (row.details as Record<string, unknown>).reason === "SESSION_REVOKED_MIDFLIGHT"
      );
      expect(revoked).toHaveLength(1);
      expect((revoked[0]?.details as Record<string, unknown>).severity).toBe("MEDIUM");
      expect(securityThreatsInc).not.toHaveBeenCalled();
    });

    it("surfaces a blacklist failure after the claim committed, and leaves the rotation persisted", async () => {
      // The blacklist write moved AFTER the claim, so this narrow path — the row
      // committed, Redis then refused — is the one the old order did not have. The
      // caller sees DATABASE_ERROR and holds a pair that IS the stored credential:
      // the rotation is not rolled back, and retrying with the presented token now
      // fails at the claim. Stranding the caller is the accepted cost of never
      // blacklisting a token the claim did not rotate.
      const throwingRedis = {
        get: vi.fn(async () => null),
        // Only the blacklist write fails. Failing every `setex` would break the login
        // that sets the fixture up, and the point here is the post-claim write alone.
        setex: vi.fn(async (key: string) => {
          if (key.startsWith(TOKEN_BLACKLIST_PREFIX)) throw new Error("redis unavailable");
          return "OK";
        }),
        del: vi.fn(async () => 1),
        sadd: vi.fn(async () => 1),
        expire: vi.fn(async () => 1),
        scard: vi.fn(async () => 0),
      };
      setRedisInstance(throwingRedis as unknown as import("ioredis").default);
      await loginFresh();
      const presentedHash = hashRefreshToken(refreshToken);

      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toBe("DATABASE_ERROR");
      // The claim committed before the throw: the stored hash moved off the presented
      // token, so the rotation persisted while its caller was told it failed.
      expect(sessionRow().refreshTokenHash).not.toBe(presentedHash);
      expect(securityThreatsInc).not.toHaveBeenCalled();
    });

    it("refuses the same token on a second presentation", async () => {
      await loginFresh();
      const rotated = await authService.refreshTokens(refreshToken, "192.168.1.100");
      expect(rotated.ok).toBe(true);
      if (!rotated.ok) return;

      const replay = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(replay.ok).toBe(false);
      expect(sessionRow().refreshTokenHash).toBe(hashRefreshToken(rotated.value.refreshToken));
    });

    it("blacklists nothing when the claim refuses", async () => {
      const events: string[] = [];
      setRedisInstance(makeRecordingRedis(events) as unknown as import("ioredis").default);
      await loginFresh();
      concurrentWriteAfterRead({ refreshTokenHash: "rotated-by-a-concurrent-caller" });

      const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

      expect(result.ok).toBe(false);
      // A refused attempt that blacklisted the token would kill the credential the WINNER
      // is still holding — the reason the blacklist write belongs after the claim.
      expect(events).toEqual([]);
    });

    it("blacklists the presented token exactly once, and only after the claim commits", async () => {
      const events: string[] = [];
      setRedisInstance(makeRecordingRedis(events) as unknown as import("ioredis").default);
      await loginFresh();
      const model = mockPrisma.prisma.adminSession as unknown as {
        updateMany: (args: unknown) => Promise<{ count: number }>;
      };
      const claim = model.updateMany;
      model.updateMany = async (args: unknown) => {
        events.push("claim");
        return claim(args);
      };

      try {
        const result = await authService.refreshTokens(refreshToken, "192.168.1.100");

        expect(result.ok).toBe(true);
        expect(events).toEqual(["claim", "blacklist"]);
      } finally {
        model.updateMany = claim;
      }
    });
  });

  describe("Refresh Token Minting", () => {
    // A rotation is a compare-and-swap on the stored refresh-token hash, and a swap is
    // only a swap when it changes the row. Without a per-mint id the refresh payload is
    // {userId,email,role,sessionId} with whole-second iat/exp, so two mints of one payload
    // inside one second are byte-identical and a rotation re-mints the token it consumed.
    // Redis is absent here by construction (the suite nulls the instance), which is exactly
    // the deployment shape where nothing else makes a mint unique.
    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

    const decodeToken = (token: string): jwt.JwtPayload => jwt.decode(token) as jwt.JwtPayload;

    /** Builds the core directly: `generateTokens` is core surface, not part of the facade. */
    const buildCore = (): InstanceType<typeof AuthServiceCore> =>
      new AuthServiceCore(
        new PrismaAdminUserRepository(mockPrisma.prisma as never),
        mfaService,
        new PrismaRoleRepository(mockPrisma.prisma as never),
        new PrismaAdminSessionRepository(mockPrisma.prisma as never),
        new InMemoryAuditLogRepository()
      );

    /** Both mints are started before either is awaited, so they share one tick. */
    const mintTwiceInOneTick = async (): Promise<[AuthTokens, AuthTokens]> => {
      const core = buildCore();
      const args = [
        "admin-user-1",
        "minting@example.com",
        "ADMIN",
        "session-1",
        { userAgent: "Mozilla/5.0", ipAddress: "192.168.1.100" },
        1,
      ] as const;

      const [first, second] = await Promise.all([
        core.generateTokens(...args),
        core.generateTokens(...args),
      ]);

      return [first, second];
    };

    it("mints two distinct refresh tokens when one payload is signed twice in the same tick", async () => {
      const [first, second] = await mintTwiceInOneTick();

      expect(first.refreshToken).not.toBe(second.refreshToken);
      expect(hashRefreshToken(first.refreshToken)).not.toBe(hashRefreshToken(second.refreshToken));
      expect(decodeToken(first.refreshToken).jti).toMatch(UUID_V4);
      expect(decodeToken(second.refreshToken).jti).toMatch(UUID_V4);
      expect(decodeToken(first.refreshToken).jti).not.toBe(decodeToken(second.refreshToken).jti);
    });

    it("carries an identical payload across those two mints apart from the per-mint id", async () => {
      const [first, second] = await mintTwiceInOneTick();

      const withoutJti = (token: string): jwt.JwtPayload => {
        const { jti: _jti, ...rest } = decodeToken(token);
        return rest;
      };

      // Uniqueness must come from the per-mint id alone. A mint that changed the session,
      // the subject or the role to become unique would rotate a different session's row.
      expect(withoutJti(first.refreshToken)).toEqual(withoutJti(second.refreshToken));
      expect(decodeToken(first.refreshToken).sessionId).toBe("session-1");
      expect(decodeToken(first.refreshToken).jti).not.toBe(decodeToken(second.refreshToken).jti);
    });
  });

  describe("Session Management", () => {
    beforeEach(async () => {
      const reg = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      if (reg.ok) testUserId = reg.value.id;

      const login = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.100",
        "Mozilla/5.0"
      );
      if (login.ok) {
        accessToken = login.value.tokens.accessToken;
        refreshToken = login.value.tokens.refreshToken;
      }
    });

    it("should get user sessions", async () => {
      const result = await authService.getUserSessions(testUserId);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(Array.isArray(result.value)).toBeTruthy();
        expect(result.value.length > 0).toBeTruthy();
      }
    });

    it("should logout successfully", async () => {
      const result = await authService.logout(refreshToken);

      expect(result.ok).toBe(true);

      const sessions = await authService.getUserSessions(testUserId);
      expect(sessions.ok).toBe(true);
      if (sessions.ok) {
        expect(sessions.value.length).toBe(0);
      }
    });

    it("should return error for non-existent session on logout", async () => {
      const result = await authService.logout("non.existent.token");

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("SESSION_NOT_FOUND");
      }
    });

    it("should revoke all sessions", async () => {
      // Create multiple sessions
      await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.101",
        "Chrome"
      );
      await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.102",
        "Firefox"
      );
      await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.103",
        "Safari"
      );

      const result = await authService.revokeAllSessions(testUserId);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value >= 3).toBeTruthy();
      }

      const sessions = await authService.getUserSessions(testUserId);
      expect(sessions.ok).toBe(true);
      if (sessions.ok) {
        expect(sessions.value.length).toBe(0);
      }
    });
  });

  describe("MFA Integration", () => {
    let mfaSecret = "";

    beforeEach(async () => {
      const reg = await authService.registerAdmin(testEmail, testPassword, testName, "ADMIN");
      if (reg.ok) testUserId = reg.value.id;
    });

    it("should setup MFA", async () => {
      const result = await mfaService.setupMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        testEmail
      );

      expect(result.ok).toBe(true);
      if (result.ok) {
        mfaSecret = result.value.secret;
      }
    });

    it("should verify and enable MFA", async () => {
      const setupResult = await mfaService.setupMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        testEmail
      );
      expect(setupResult.ok).toBe(true);
      if (!setupResult.ok) return;
      mfaSecret = setupResult.value.secret;

      const { authenticator } = await import("otplib");
      const validToken = authenticator.generate(mfaSecret);

      const result = await mfaService.verifyMfaSetup(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        validToken
      );
      expect(result.ok).toBe(true);
    });

    it("should require MFA token on login", async () => {
      // Setup and enable MFA
      const setupResult = await mfaService.setupMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        testEmail
      );
      if (setupResult.ok) {
        mfaSecret = setupResult.value.secret;
        const { authenticator } = await import("otplib");
        await mfaService.verifyMfaSetup(
          { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
          authenticator.generate(mfaSecret)
        );
      }

      const result = await authService.login(
        { email: testEmail, password: testPassword },
        "192.168.1.104",
        "Mozilla/5.0 Test"
      );

      expect(result.ok).toBe(true);
      if (result.ok && "mfaRequired" in result.value) {
        expect(result.value.mfaRequired).toBe(true);
      }
    });

    it("should reject invalid MFA token", async () => {
      // Setup and enable MFA
      const setupResult = await mfaService.setupMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        testEmail
      );
      if (setupResult.ok) {
        mfaSecret = setupResult.value.secret;
        const { authenticator } = await import("otplib");
        await mfaService.verifyMfaSetup(
          { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
          authenticator.generate(mfaSecret)
        );
      }

      const result = await authService.login(
        { email: testEmail, password: testPassword, mfaToken: "000000" },
        "192.168.1.104",
        "Mozilla/5.0 Test"
      );

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe("INVALID_MFA_TOKEN");
      }
    });

    it("should login successfully with valid MFA token", async () => {
      // Setup and enable MFA
      const setupResult = await mfaService.setupMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        testEmail
      );
      if (setupResult.ok) {
        mfaSecret = setupResult.value.secret;
        const { authenticator } = await import("otplib");
        await mfaService.verifyMfaSetup(
          { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
          authenticator.generate(mfaSecret)
        );
      }

      const { authenticator } = await import("otplib");
      const validToken = authenticator.generate(mfaSecret);

      const result = await authService.login(
        { email: testEmail, password: testPassword, mfaToken: validToken },
        "192.168.1.104",
        "Mozilla/5.0 Test"
      );

      expect(result.ok).toBe(true);
      if (result.ok && "user" in result.value) {
        expect(result.value.tokens).toBeTruthy();
      }
    });

    it("should disable MFA", async () => {
      // Setup and enable MFA first
      const setupResult = await mfaService.setupMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        testEmail
      );
      if (setupResult.ok) {
        mfaSecret = setupResult.value.secret;
        const { authenticator } = await import("otplib");
        await mfaService.verifyMfaSetup(
          { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
          authenticator.generate(mfaSecret)
        );
      }

      const { authenticator } = await import("otplib");
      const validToken = authenticator.generate(mfaSecret);

      const result = await mfaService.disableMfa(
        { type: MFA_SUBJECT_TYPE.ADMIN, id: testUserId },
        validToken
      );
      expect(result.ok).toBe(true);
    });
  });
});
