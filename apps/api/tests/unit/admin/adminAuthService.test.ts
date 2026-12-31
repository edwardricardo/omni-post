/**
 * @file adminAuthService.test.ts
 * @description Unit tests for AdminAuthService. Uses in-memory mocked Prisma
 *              stores via vi.hoisted() so no real database connection is required.
 *              Argon2 and JWT run for real to ensure correct crypto behavior.
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect, vi } from "vitest";
import { randomUUID } from "crypto";
import jwt from "jsonwebtoken";
import argon2 from "argon2";

// ---------------------------------------------------------------------------
// In-memory stores & mock Prisma (hoisted above vi.mock)
// ---------------------------------------------------------------------------

interface AdminUserRecord extends Record<string, unknown> {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  passwordHashAlgo: string;
  role: string;
  isActive: boolean;
  mfaEnabled: boolean;
  mfaSecret: string | null;
  mfaBackupCodes: string[];
  mfaBackupUsedAt: Record<string, unknown>;
  failedLoginAttempts: number;
  lockedUntil: Date | null;
  lockReason: string | null;
  maxConcurrentSessions: number;
  passwordHistory: string[];
  passwordChangedAt: Date | null;
  passwordResetToken: string | null;
  passwordResetExpires: Date | null;
  mustChangePassword: boolean;
  emailVerified: boolean;
  timezone: string | null;
  locale: string | null;
  department: string | null;
  team: string | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

interface AdminSessionRecord extends Record<string, unknown> {
  id: string;
  userId: string;
  refreshToken: string;
  csrfToken: string;
  ipAddress: string | null;
  userAgent: string | null;
  deviceId: string | null;
  deviceName: string | null;
  location: unknown;
  isActive: boolean;
  expiresAt: Date;
  lastActivityAt: Date;
  revokedAt: Date | null;
  revokeReason: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const { mockModule, stores } = vi.hoisted(() => {
  const { randomUUID: genId } = require("crypto") as typeof import("crypto");

  // Mutable stores shared between mock and tests
  const _stores = {
    adminUsers: [] as AdminUserRecord[],
    adminSessions: [] as AdminSessionRecord[],
    auditLogs: [] as Record<string, unknown>[],
  };

  // -------------------------------------------------------------------------
  // Helper: match a Prisma-style where clause against a record
  // -------------------------------------------------------------------------
  function matchesWhere(record: Record<string, unknown>, where: Record<string, unknown>): boolean {
    for (const [key, val] of Object.entries(where)) {
      if (key === "OR") {
        const orClauses = val as Record<string, unknown>[];
        if (!orClauses.some((clause) => matchesWhere(record, clause))) return false;
        continue;
      }
      if (key === "AND") {
        const andClauses = val as Record<string, unknown>[];
        if (!andClauses.every((clause) => matchesWhere(record, clause))) return false;
        continue;
      }
      if (val && typeof val === "object" && !Array.isArray(val) && !(val instanceof Date)) {
        const ops = val as Record<string, unknown>;
        if ("in" in ops) {
          if (!(ops.in as unknown[]).includes(record[key])) return false;
          continue;
        }
        if ("gt" in ops) {
          if (!((record[key] as Date) > (ops.gt as Date))) return false;
          continue;
        }
        if ("lt" in ops) {
          if (!((record[key] as Date) < (ops.lt as Date))) return false;
          continue;
        }
        if ("gte" in ops) {
          if (!((record[key] as Date) >= (ops.gte as Date))) return false;
          continue;
        }
        continue;
      }
      if (record[key] !== val) return false;
    }
    return true;
  }

  function applySelect<T extends Record<string, unknown>>(
    record: T,
    select?: Record<string, boolean>
  ): T {
    if (!select) return record;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(select)) {
      if (select[key]) {
        result[key] = record[key];
      }
    }
    return result as T;
  }

  // -------------------------------------------------------------------------
  // Mock Prisma client — vi.fn() is available in vi.hoisted() scope
  // -------------------------------------------------------------------------
  const fn = vi.fn;

  const prisma = {
    adminUser: {
      findUnique: fn(
        async ({
          where,
          select,
        }: {
          where: Record<string, unknown>;
          select?: Record<string, boolean>;
        }) => {
          const user = _stores.adminUsers.find((u) => matchesWhere(u, where)) ?? null;
          if (!user) return null;
          return select ? applySelect({ ...user }, select) : { ...user };
        }
      ),
      findFirst: fn(
        async ({
          where,
          select,
        }: {
          where: Record<string, unknown>;
          select?: Record<string, boolean>;
        }) => {
          const user = _stores.adminUsers.find((u) => matchesWhere(u, where)) ?? null;
          if (!user) return null;
          return select ? applySelect({ ...user }, select) : { ...user };
        }
      ),
      update: fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const idx = _stores.adminUsers.findIndex((u) => matchesWhere(u, where));
          if (idx === -1) return null;
          const current = _stores.adminUsers[idx]!;
          const updated = {
            ...current,
            ...data,
            updatedAt: new Date(),
          } as AdminUserRecord;
          _stores.adminUsers[idx] = updated;
          return updated;
        }
      ),
      create: fn(async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date();
        const record: AdminUserRecord = {
          id: genId(),
          email: "",
          name: "",
          passwordHash: "",
          passwordHashAlgo: "argon2id",
          role: "ADMIN",
          isActive: true,
          mfaEnabled: false,
          mfaSecret: null,
          mfaBackupCodes: [],
          mfaBackupUsedAt: {},
          failedLoginAttempts: 0,
          lockedUntil: null,
          lockReason: null,
          maxConcurrentSessions: 3,
          passwordHistory: [],
          passwordChangedAt: null,
          passwordResetToken: null,
          passwordResetExpires: null,
          mustChangePassword: false,
          emailVerified: false,
          timezone: null,
          locale: null,
          department: null,
          team: null,
          lastLoginAt: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        _stores.adminUsers.push(record);
        return record;
      }),
    },
    adminSession: {
      create: fn(async ({ data }: { data: Record<string, unknown> }) => {
        const now = new Date();
        const record: AdminSessionRecord = {
          id: genId(),
          userId: "",
          refreshToken: "",
          csrfToken: "",
          ipAddress: null,
          userAgent: null,
          deviceId: null,
          deviceName: null,
          location: null,
          isActive: true,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          lastActivityAt: now,
          revokedAt: null,
          revokeReason: null,
          createdAt: now,
          updatedAt: now,
          ...data,
        };
        _stores.adminSessions.push(record);
        return record;
      }),
      findUnique: fn(
        async ({
          where,
          include,
        }: {
          where: Record<string, unknown>;
          include?: Record<string, boolean>;
        }) => {
          const session = _stores.adminSessions.find((s) => matchesWhere(s, where)) ?? null;
          if (!session) return null;
          const result = { ...session };
          if (include?.user) {
            const user = _stores.adminUsers.find((u) => u.id === session.userId) ?? null;
            (result as Record<string, unknown>).user = user ? { ...user } : null;
          }
          return result;
        }
      ),
      findMany: fn(
        async ({
          where,
          select,
        }: {
          where?: Record<string, unknown>;
          orderBy?: unknown;
          select?: Record<string, boolean>;
        } = {}) => {
          const filtered = where
            ? _stores.adminSessions.filter((s) => matchesWhere(s, where))
            : [..._stores.adminSessions];
          if (select) {
            return filtered.map((s) => applySelect({ ...s }, select));
          }
          return filtered.map((s) => ({ ...s }));
        }
      ),
      update: fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          const idx = _stores.adminSessions.findIndex((s) => matchesWhere(s, where));
          if (idx === -1) return null;
          const current = _stores.adminSessions[idx]!;
          const updated = {
            ...current,
            ...data,
            updatedAt: new Date(),
          } as AdminSessionRecord;
          _stores.adminSessions[idx] = updated;
          return updated;
        }
      ),
      updateMany: fn(
        async ({
          where,
          data,
        }: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          let count = 0;
          for (let i = 0; i < _stores.adminSessions.length; i++) {
            const session = _stores.adminSessions[i]!;
            if (matchesWhere(session, where)) {
              _stores.adminSessions[i] = {
                ...session,
                ...data,
                updatedAt: new Date(),
              } as AdminSessionRecord;
              count++;
            }
          }
          return { count };
        }
      ),
      deleteMany: fn(async ({ where }: { where?: Record<string, unknown> } = {}) => {
        if (!where) {
          const count = _stores.adminSessions.length;
          _stores.adminSessions.length = 0;
          return { count };
        }
        const before = _stores.adminSessions.length;
        _stores.adminSessions = _stores.adminSessions.filter((s) => !matchesWhere(s, where));
        return { count: before - _stores.adminSessions.length };
      }),
    },
    auditLog: {
      create: fn(async ({ data }: { data: Record<string, unknown> }) => {
        const record = { id: genId(), createdAt: new Date(), ...data };
        _stores.auditLogs.push(record);
        return record;
      }),
    },
    securitySettings: {
      findFirst: fn(async () => ({ sessionTimeoutMinutes: 15 })),
    },
    $connect: fn(async () => undefined),
    $disconnect: fn(async () => undefined),
    $transaction: fn(async (fnOrArray: unknown) => {
      if (typeof fnOrArray === "function") {
        return (fnOrArray as (tx: unknown) => Promise<unknown>)(prisma);
      }
      return fnOrArray;
    }),
  };

  return { mockModule: { prisma }, stores: _stores };
});

// ---------------------------------------------------------------------------
// Module mocks (vi.mock is hoisted; mockModule is available via vi.hoisted)
// ---------------------------------------------------------------------------

vi.mock("@infra/prisma", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@infra/prisma")>();
  return { ...actual, ...mockModule };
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
  return {
    logger: noopLogger,
    authLogger: noopLogger,
    createLogger: () => noopLogger,
    default: noopLogger,
  };
});

// ---------------------------------------------------------------------------
// Import SUT (after mocks are set up)
// ---------------------------------------------------------------------------

import { AdminAuthService } from "../../../src/admin/auth/AdminAuthService.js";
import { TokenService } from "../../../src/admin/auth/TokenService.js";
import { validatePasswordStrength } from "../../../src/admin/auth/adminAuthSchemas.js";
import type { PrismaClient } from "@infra/prisma";

// ---------------------------------------------------------------------------
// Test data constants
// ---------------------------------------------------------------------------

const TEST_EMAIL = "admin-unit@test.omnipost.dev";
const TEST_PASSWORD = "SecureP@ss123!";

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe("AdminAuthService (Unit - Mocked Prisma)", () => {
  let authService: AdminAuthService;
  let testUserId: string;

  beforeEach(async () => {
    // Reset all stores
    stores.adminUsers.length = 0;
    stores.adminSessions.length = 0;
    stores.auditLogs.length = 0;

    // Clear mock call history
    vi.clearAllMocks();

    // Create service instance with a permissive BF stub (tests credential
    // verification paths, not the brute-force gate itself).
    const bfStub = {
      checkLoginAttempt: vi.fn(async () => ({
        allowed: true,
        delaySeconds: 0,
        captchaRequired: false,
      })),
      recordFailedAttempt: vi.fn(async () => undefined),
      recordSuccessfulAttempt: vi.fn(async () => undefined),
      unlockAccount: vi.fn(async () => true),
      unblockIp: vi.fn(async () => true),
    };
    authService = new AdminAuthService(mockModule.prisma as unknown as PrismaClient, bfStub);

    // Seed a test admin user with a real argon2 hash
    const passwordHash = await argon2.hash(TEST_PASSWORD);
    testUserId = randomUUID();

    stores.adminUsers.push({
      id: testUserId,
      email: TEST_EMAIL,
      name: "Test Admin",
      passwordHash,
      passwordHashAlgo: "argon2id",
      role: "ADMIN",
      isActive: true,
      mfaEnabled: false,
      mfaSecret: null,
      mfaBackupCodes: [],
      mfaBackupUsedAt: {},
      failedLoginAttempts: 0,
      lockedUntil: null,
      lockReason: null,
      maxConcurrentSessions: 3,
      passwordHistory: [],
      passwordChangedAt: null,
      passwordResetToken: null,
      passwordResetExpires: null,
      mustChangePassword: false,
      emailVerified: true,
      timezone: null,
      locale: null,
      department: null,
      team: null,
      lastLoginAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  describe("Profile", () => {
    it("findAdminContactByEmail returns name+email for an existing admin", async () => {
      const contact = await authService.findAdminContactByEmail(TEST_EMAIL);
      expect(contact).toEqual({ name: "Test Admin", email: TEST_EMAIL });
    });

    it("findAdminContactByEmail returns null when no admin matches", async () => {
      const contact = await authService.findAdminContactByEmail("nobody@example.com");
      expect(contact).toBeNull();
    });
  });

  describe("Token Verification", () => {
    it("should verify a valid access token", async () => {
      const payload = {
        sub: testUserId,
        email: TEST_EMAIL,
        name: "Test Admin",
        role: "ADMIN",
        type: "access",
        sid: randomUUID(),
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 15 * 60,
      };

      const token = jwt.sign(
        payload,
        process.env.ADMIN_JWT_ACCESS_SECRET || "admin-jwt-access-dev-only",
        {
          issuer: "omnipost-admin",
          audience: "omnipost-admin-api",
        }
      );

      const result = authService.verifyAccessToken(token);

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.sub).toBe(testUserId);
        expect(result.value.email).toBe(TEST_EMAIL);
        expect(result.value.type).toBe("access");
      }
    });

    it("should reject an expired access token", async () => {
      const payload = {
        sub: testUserId,
        email: TEST_EMAIL,
        name: "Test Admin",
        role: "ADMIN",
        type: "access",
        iat: Math.floor(Date.now() / 1000) - 3600,
        exp: Math.floor(Date.now() / 1000) - 1800,
      };

      const token = jwt.sign(
        payload,
        process.env.ADMIN_JWT_ACCESS_SECRET || "admin-jwt-access-dev-only",
        {
          issuer: "omnipost-admin",
          audience: "omnipost-admin-api",
        }
      );

      const result = authService.verifyAccessToken(token);

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(result.error).toBe("TOKEN_EXPIRED");
      }
    });

    it("should reject an invalid access token", async () => {
      const result = authService.verifyAccessToken("invalid-token");

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(result.error).toBe("INVALID_TOKEN");
      }
    });

    it("should reject a refresh token used as access token", async () => {
      const payload = {
        sub: testUserId,
        sessionId: randomUUID(),
        type: "refresh",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 7 * 24 * 60 * 60,
      };

      const token = jwt.sign(
        payload,
        process.env.ADMIN_JWT_ACCESS_SECRET || "admin-jwt-access-dev-only",
        {
          issuer: "omnipost-admin",
          audience: "omnipost-admin-api",
        }
      );

      const result = authService.verifyAccessToken(token);

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(result.error).toBe("INVALID_TOKEN");
      }
    });
  });

  describe("Login Flow", () => {
    const testDevice = {
      deviceId: randomUUID(),
      userAgent: "Test/1.0",
      ipAddress: "127.0.0.1",
      deviceName: "Test Device",
    };

    it("should successfully login with valid credentials", async () => {
      const result = await authService.login(
        {
          email: TEST_EMAIL,
          password: TEST_PASSWORD,
          rememberMe: false,
        },
        testDevice
      );

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.tokens.accessToken).toBeTruthy();
        expect(result.value.tokens.refreshToken).toBeTruthy();
        expect(result.value.tokens.expiresIn > 0).toBeTruthy();
        expect(result.value.user).toBeTruthy();
        expect(result.value.user.email).toBe(TEST_EMAIL);
      }
    });

    it("should reject login with invalid password", async () => {
      const result = await authService.login(
        {
          email: TEST_EMAIL,
          password: "wrong-password",
          rememberMe: false,
        },
        { ...testDevice, deviceId: randomUUID() }
      );

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(
          result.error === "INVALID_CREDENTIALS" || result.error === "AUTHENTICATION_FAILED"
        ).toBeTruthy();
      }
    });

    it("should reject login with non-existent email", async () => {
      const result = await authService.login(
        {
          email: "nonexistent@test.omnipost.dev",
          password: TEST_PASSWORD,
          rememberMe: false,
        },
        { ...testDevice, deviceId: randomUUID() }
      );

      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(
          result.error === "INVALID_CREDENTIALS" || result.error === "USER_NOT_FOUND"
        ).toBeTruthy();
      }
    });
  });

  describe("Token Refresh Flow", () => {
    let validRefreshToken: string;
    let csrfToken: string;
    const testDevice = {
      deviceId: randomUUID(),
      userAgent: "Test/1.0",
      ipAddress: "127.0.0.1",
    };

    beforeEach(async () => {
      // Login to get a valid refresh token
      const loginResult = await authService.login(
        {
          email: TEST_EMAIL,
          password: TEST_PASSWORD,
          rememberMe: false,
        },
        { ...testDevice, deviceId: randomUUID() }
      );

      if (loginResult.ok) {
        validRefreshToken = loginResult.value.tokens.refreshToken;
        csrfToken = loginResult.value.tokens.csrfToken;
      }
    });

    it("should refresh tokens with valid refresh token", async () => {
      if (!validRefreshToken || !csrfToken) {
        expect.unreachable("No valid tokens from login");
      }

      const result = await authService.refreshToken({
        refreshToken: validRefreshToken,
        csrfToken,
      });

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.tokens.accessToken).toBeTruthy();
        expect(result.value.tokens.refreshToken).toBeTruthy();
        expect(result.value.tokens.expiresIn > 0).toBeTruthy();
      }
    });

    it("should reject refresh with invalid token", async () => {
      const result = await authService.refreshToken({
        refreshToken: "invalid-refresh-token",
        csrfToken: "fake-csrf",
      });

      expect(result.ok).toBeFalsy();
    });

    it("refuses a CSRF token of the right length that is not the session's", async () => {
      const wrong = `${csrfToken.slice(0, -1)}${csrfToken.endsWith("0") ? "1" : "0"}`;

      const renewed = await authService.refreshToken({
        refreshToken: validRefreshToken,
        csrfToken: wrong,
      });

      expect(renewed).toEqual({ ok: false, error: "CSRF_TOKEN_MISMATCH" });
    });

    it("refuses a refresh token signed for the session that is not the one it stored", async () => {
      const session = stores.adminSessions.at(-1)!;
      const another = new TokenService().generateRefreshToken(
        session.userId,
        session.id,
        false,
        randomUUID()
      );

      const renewed = await authService.refreshToken({ refreshToken: another, csrfToken });

      expect(renewed).toEqual({ ok: false, error: "INVALID_TOKEN" });
    });

    it("refuses to renew for a deactivated administrator, and closes nothing", async () => {
      stores.adminUsers[0]!.isActive = false;

      const renewed = await authService.refreshToken({
        refreshToken: validRefreshToken,
        csrfToken,
      });

      expect(renewed).toEqual({ ok: false, error: "ACCOUNT_INACTIVE" });
      expect(stores.adminSessions.map(({ isActive }) => isActive)).toEqual([true]);
    });

    it("names the stored session in the access token of the sign-in and of the renewal", async () => {
      const signedIn = await authService.login(
        { email: TEST_EMAIL, password: TEST_PASSWORD, rememberMe: false },
        { ...testDevice, deviceId: randomUUID() }
      );
      if (!signedIn.ok) throw new Error(`the sign-in must succeed, got ${signedIn.error}`);
      const { accessToken, refreshToken, csrfToken: ownCsrf } = signedIn.value.tokens;
      const renewed = await authService.refreshToken({ refreshToken, csrfToken: ownCsrf });
      if (!renewed.ok) throw new Error(`the renewal must succeed, got ${renewed.error}`);

      const sessionId = stores.adminSessions.at(-1)?.id;
      expect(jwt.decode(accessToken)).toMatchObject({ sid: sessionId });
      expect(jwt.decode(renewed.value.tokens.accessToken)).toMatchObject({ sid: sessionId });
    });
  });

  describe("Logout Flow", () => {
    const testDevice = {
      deviceId: randomUUID(),
      userAgent: "Test/1.0",
      ipAddress: "127.0.0.1",
    };

    it("refuses to renew the session of a sign-in once its refresh token signed out", async () => {
      const signedIn = await authService.login(
        { email: TEST_EMAIL, password: TEST_PASSWORD, rememberMe: false },
        { ...testDevice, deviceId: randomUUID() }
      );
      if (!signedIn.ok) throw new Error(`the sign-in must succeed, got ${signedIn.error}`);
      const { refreshToken, csrfToken } = signedIn.value.tokens;

      const signedOut = await authService.logout(refreshToken);
      const renewed = await authService.refreshToken({ refreshToken, csrfToken });

      expect(signedOut).toEqual({ ok: true, value: true });
      expect(renewed).toEqual({ ok: false, error: "SESSION_EXPIRED" });
    });
  });

  describe("Password Validation", () => {
    it("should accept strong passwords", async () => {
      const strongPasswords = ["SecureP@ss123!", "MyS3cur3P@ssw0rd!", "C0mpl3x!P@ssword"];

      const refused = strongPasswords.filter(
        (password) => !validatePasswordStrength(password).valid
      );

      expect(refused).toEqual([]);
    });

    it.each([
      ["eleven characters", "SecureP@s1!", "Password must be at least 12 characters long"],
      ["no lower case", "SECUREP@SS123!", "Password must contain lowercase letters"],
      ["no upper case", "securep@ss123!", "Password must contain uppercase letters"],
      ["no digit", "SecureP@ssword!", "Password must contain numbers"],
      ["no special character", "SecurePass1234", "Password must contain special characters"],
    ])("refuses a password for the one rule it breaks given %s", (_rule, password, error) => {
      expect(validatePasswordStrength(password)).toMatchObject({ valid: false, errors: [error] });
    });
  });
});
