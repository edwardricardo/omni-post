/**
 * @file adminAuthService.accountSecurity.test.ts
 * @description Unit tier for the account-security operations an administrator runs on the
 *   administrator's own account through `AdminAuthService`: the password change, the
 *   forgotten-password request and its completion, the sign-out, and the second factor's
 *   enrolment, activation, removal and status. The service and its `PasswordService` run for real over the
 *   stateful fake of the Prisma client, so each outcome is read from the stored rows and the
 *   audit rows. The MFA service is a recording double: these methods own the subject they name
 *   and the codes they answer, not the second factor's state.
 * @layer infrastructure
 */

import { describe, it, beforeAll, beforeEach, afterEach, expect, vi } from "vitest";
import { err, ok, type Result } from "@shared/types";
import { MFA_SUBJECT_TYPE, type BruteForceProtectionPort } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { AdminAuthService } from "../../../src/admin/auth/AdminAuthService.js";
import type { MfaService } from "../../../src/admin/auth/MfaService.js";
import { TokenService } from "../../../src/admin/auth/TokenService.js";
import { hashPassword, verifyPassword } from "../../../src/auth/passwordHashing.js";
import {
  createStatefulAdminUserPrismaFake,
  type FakeAdminUserRow,
  type StatefulAdminUserPrismaFake,
} from "../helpers/statefulAdminUserPrismaFake.js";

const ADMIN_ID = "admin-account-security";
const ADMIN_EMAIL = "owner.admin@account-security.test";
const TYPED_EMAIL = "  Owner.Admin@Account-Security.TEST ";
const SESSION_ID = "session-of-the-signed-in-admin";
const OTHER_DEVICE_SESSION_ID = "session-of-the-same-admin-elsewhere";
const SECOND_ADMIN_ID = "admin-account-security-second";
const SECOND_ADMIN_EMAIL = "second.admin@account-security.test";
const SECOND_SESSION_ID = "session-of-the-second-admin";
const UNKNOWN_ADMIN_ID = "admin-no-row-holds";
const UNKNOWN_EMAIL = "nobody@account-security.test";

/** Fixture passwords, each distinct so a wrong field cannot pass by collision. */
const CURRENT_PASSWORD = "Fixture-Current-Pw-7q!";
const SECOND_ADMIN_PASSWORD = "Fixture-Second-Pw-6w#";
const NEW_PASSWORD = "Fixture-Next-Pw-8k!";
const GUESSED_PASSWORD = "Fixture-Guessed-Pw-2z?";

const RESET_TOKEN = "00000000-0000-4000-8000-000000000001";
const FORGED_RESET_TOKEN = "00000000-0000-4000-8000-000000000002";
const STAND_IN_TOKEN = "reset_token_placeholder";
const AUDIT_WRITE_FAILURE = "the fixture's audit write fails";
const FORGED_REFRESH_TOKEN = "fixture-refresh-token-nobody-signed";
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const MFA_CODE = "482913";
const MFA_SECRET = "JBSWY3DPEHPK3PXP";
const QR_CODE_URL = "data:image/png;base64,Zml4dHVyZS1xcg==";
const BACKUP_CODES = ["F1X7-AAAA", "F1X7-BBBB", "F1X7-CCCC"];
const ADMIN_SUBJECT = { type: MFA_SUBJECT_TYPE.ADMIN, id: ADMIN_ID };

const NOW = new Date("2026-12-16T10:00:00.000Z");
const ONE_HOUR_MS = 60 * 60 * 1000;

interface Hashes {
  current: string;
  secondAdmin: string;
}

let hashes: Hashes;

beforeAll(async () => {
  hashes = {
    current: await hashPassword(CURRENT_PASSWORD),
    secondAdmin: await hashPassword(SECOND_ADMIN_PASSWORD),
  };
});

/** What each method of the MFA service answers. */
interface MfaAnswers {
  setupMfa: Result<unknown, string>;
  verifyMfaSetup: Result<unknown, string>;
  disableMfa: Result<unknown, string>;
  getMfaStatus: Result<unknown, string>;
}

/** Every method succeeds unless a test names its answer. */
const SUCCESSFUL_MFA: MfaAnswers = {
  setupMfa: ok({
    secret: MFA_SECRET,
    qrCodeUrl: QR_CODE_URL,
    backupCodes: BACKUP_CODES,
    manualEntryKey: MFA_SECRET,
  }),
  verifyMfaSetup: ok({ backupCodes: BACKUP_CODES }),
  disableMfa: ok(undefined),
  getMfaStatus: ok({ enabled: true, backupCodesCount: 7 }),
};

/** The MFA service's methods these operations reach, recording the subject and the code. */
function makeMfa(overrides: Partial<MfaAnswers> = {}) {
  const answers = { ...SUCCESSFUL_MFA, ...overrides };
  return {
    setupMfa: vi.fn(async (_subject: unknown) => answers.setupMfa),
    verifyMfaSetup: vi.fn(async (_subject: unknown, _code: string) => answers.verifyMfaSetup),
    disableMfa: vi.fn(async (_subject: unknown, _code: string) => answers.disableMfa),
    getMfaStatus: vi.fn(async (_subject: unknown) => answers.getMfaStatus),
  };
}

type MfaDouble = ReturnType<typeof makeMfa>;

/** A brute-force port no operation of this suite consults; it records every call. */
function makeBruteForce(): BruteForceProtectionPort {
  return {
    checkLoginAttempt: vi.fn(async () => ({
      allowed: true,
      delaySeconds: 0,
      captchaRequired: false,
    })),
    recordFailedAttempt: vi.fn(async () => undefined),
    recordSuccessfulAttempt: vi.fn(async () => undefined),
    unlockAccount: vi.fn(async () => true),
    unblockIp: vi.fn(async () => true),
    getStats: vi.fn(async () => ({
      lockedAccounts: 0,
      blockedIps: 0,
      recentFailures: 0,
      suspiciousActivities: 0,
    })),
  };
}

interface Harness {
  readonly fake: StatefulAdminUserPrismaFake;
  readonly service: AdminAuthService;
  readonly mfa: MfaDouble;
  readonly audit: Record<string, unknown>[];
}

/**
 * The signed-in administrator and a second one, each holding one active session, behind the
 * real service. The audit `create` records, so the security events are observable.
 */
function makeHarness(
  options: {
    admin?: Partial<FakeAdminUserRow>;
    mfa?: Partial<MfaAnswers>;
    /** How many audit writes fail before they succeed. */
    auditFailures?: number;
  } = {}
): Harness {
  const fake = createStatefulAdminUserPrismaFake();
  fake.seedAdmin({
    id: ADMIN_ID,
    email: ADMIN_EMAIL,
    passwordHash: hashes.current,
    ...options.admin,
  });
  fake.seedAdmin({
    id: SECOND_ADMIN_ID,
    email: SECOND_ADMIN_EMAIL,
    passwordHash: hashes.secondAdmin,
  });
  fake.seedSession({ id: SESSION_ID, userId: ADMIN_ID });
  fake.seedSession({ id: SECOND_SESSION_ID, userId: SECOND_ADMIN_ID });

  const audit: Record<string, unknown>[] = [];
  let auditFailures = options.auditFailures ?? 0;
  const delegates = {
    ...(fake.client as unknown as Record<string, unknown>),
    auditLog: {
      create: async (args: { data: Record<string, unknown> }) => {
        if (auditFailures > 0) {
          auditFailures -= 1;
          throw new Error(AUDIT_WRITE_FAILURE);
        }
        audit.push(args.data);
        return args.data;
      },
    },
  };
  const client = {
    ...delegates,
    $transaction: <T>(work: (tx: unknown) => Promise<T>) =>
      fake.inTransaction(() => work(delegates)),
  } as unknown as PrismaClient;

  const mfa = makeMfa(options.mfa);
  return {
    fake,
    service: new AdminAuthService(client, makeBruteForce(), mfa as unknown as MfaService),
    mfa,
    audit,
  };
}

/** A stored administrator, asserted to exist. */
function stored(harness: Harness, id: string): FakeAdminUserRow {
  const row = harness.fake.readAdmin(id);
  if (!row) throw new Error(`the fixture administrator ${id} must still exist`);
  return row;
}

/** Whether each session of the administrator is still active, in seeding order. */
function sessionsActive(harness: Harness, id: string): boolean[] {
  return harness.fake.readSessions(id).map((session) => session.isActive);
}

describe("AdminAuthService.changePassword", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("stores the new password, revokes the administrator's sessions and records the change when the current password verifies", async () => {
    const harness = makeHarness();

    const result = await harness.service.changePassword(ADMIN_ID, CURRENT_PASSWORD, NEW_PASSWORD);

    expect(result).toEqual(ok(true));
    expect(await verifyPassword(stored(harness, ADMIN_ID).passwordHash, NEW_PASSWORD)).toBe(true);
    expect(harness.fake.readSessions(ADMIN_ID).map((s) => [s.isActive, s.revokeReason])).toEqual([
      [false, "PASSWORD_CHANGED"],
    ]);
    expect(harness.audit).toEqual([
      {
        action: "PASSWORD_CHANGED",
        resource: "AdminAuth",
        success: true,
        userId: ADMIN_ID,
        actorType: "ADMIN",
      },
    ]);
  });

  it("leaves a second administrator's password and session untouched", async () => {
    const harness = makeHarness();

    await harness.service.changePassword(ADMIN_ID, CURRENT_PASSWORD, NEW_PASSWORD);

    expect(stored(harness, SECOND_ADMIN_ID).passwordHash).toBe(hashes.secondAdmin);
    expect(sessionsActive(harness, SECOND_ADMIN_ID)).toEqual([true]);
  });

  it("refuses a guessed current password with INVALID_CREDENTIALS, keeps the password and the sessions, and records the refused attempt", async () => {
    const harness = makeHarness();

    const result = await harness.service.changePassword(ADMIN_ID, GUESSED_PASSWORD, NEW_PASSWORD);

    expect(result).toEqual(err("INVALID_CREDENTIALS"));
    expect(harness.fake.writes()).toEqual([]);
    expect(sessionsActive(harness, ADMIN_ID)).toEqual([true]);
    expect(harness.audit).toEqual([
      {
        action: "PASSWORD_CHANGED",
        resource: "AdminAuth",
        success: false,
        userId: ADMIN_ID,
        actorType: "ADMIN",
        error: "Invalid current password",
      },
    ]);
  });
});

describe("AdminAuthService.initiatePasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores a token valid for one hour on the administrator the typed e-mail names, records the request and returns that token", async () => {
    const harness = makeHarness();

    const result = await harness.service.initiatePasswordReset(TYPED_EMAIL);

    const row = stored(harness, ADMIN_ID);
    expect(result).toEqual(ok(row.passwordResetToken));
    expect(row.passwordResetToken).toMatch(UUID_V4);
    expect(row.passwordResetExpires).toEqual(new Date(NOW.getTime() + ONE_HOUR_MS));
    expect(stored(harness, SECOND_ADMIN_ID).passwordResetToken).toBeNull();
    expect(harness.audit).toEqual([
      {
        action: "PASSWORD_RESET_REQUESTED",
        resource: "AdminAuth",
        success: true,
        userId: ADMIN_ID,
        actorType: "ADMIN",
      },
    ]);
  });

  it("answers the stand-in value to an address probed for existence that no administrator holds, and writes nothing", async () => {
    const harness = makeHarness();

    const result = await harness.service.initiatePasswordReset(UNKNOWN_EMAIL);

    expect(result).toEqual(ok(STAND_IN_TOKEN));
    expect(harness.fake.writes()).toEqual([]);
    expect(harness.audit).toEqual([]);
  });

  it("answers the stand-in value for a deactivated administrator, whose row gets no token", async () => {
    const harness = makeHarness({ admin: { isActive: false } });

    const result = await harness.service.initiatePasswordReset(ADMIN_EMAIL);

    expect(result).toEqual(ok(STAND_IN_TOKEN));
    expect(stored(harness, ADMIN_ID).passwordResetToken).toBeNull();
    expect(harness.audit).toEqual([]);
  });
});

describe("AdminAuthService.confirmPasswordReset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** The administrator holding a live reset token. */
  function makeResetHarness(): Harness {
    return makeHarness({
      admin: {
        passwordResetToken: RESET_TOKEN,
        passwordResetExpires: new Date(Date.now() + ONE_HOUR_MS),
      },
    });
  }

  it("consumes a live token: the new password verifies, the token is cleared, the sessions are revoked and the completion is recorded", async () => {
    const harness = makeResetHarness();

    const result = await harness.service.confirmPasswordReset(RESET_TOKEN, NEW_PASSWORD);

    const row = stored(harness, ADMIN_ID);
    expect(result).toEqual(ok(true));
    expect(await verifyPassword(row.passwordHash, NEW_PASSWORD)).toBe(true);
    expect(row.passwordResetToken).toBeNull();
    expect(harness.fake.readSessions(ADMIN_ID).map((s) => [s.isActive, s.revokeReason])).toEqual([
      [false, "PASSWORD_RESET"],
    ]);
    expect(sessionsActive(harness, SECOND_ADMIN_ID)).toEqual([true]);
    expect(harness.audit).toEqual([
      {
        action: "PASSWORD_RESET_COMPLETED",
        resource: "AdminAuth",
        success: true,
        userId: ADMIN_ID,
        actorType: "ADMIN",
      },
    ]);
  });

  it("refuses a forged token no administrator was issued with INVALID_TOKEN and changes no password", async () => {
    const harness = makeResetHarness();

    const result = await harness.service.confirmPasswordReset(FORGED_RESET_TOKEN, NEW_PASSWORD);

    expect(result).toEqual(err("INVALID_TOKEN"));
    expect(harness.fake.writes()).toEqual([]);
    expect(stored(harness, ADMIN_ID).passwordHash).toBe(hashes.current);
    expect(harness.audit).toEqual([]);
  });
});

describe("AdminAuthService.logout", () => {
  const tokens = new TokenService();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("closes the session the refresh token names and records the sign-out, and leaves the other sessions open", async () => {
    const harness = makeHarness();
    harness.fake.seedSession({ id: OTHER_DEVICE_SESSION_ID, userId: ADMIN_ID });

    const result = await harness.service.logout(
      tokens.generateRefreshToken(ADMIN_ID, SESSION_ID, false)
    );

    expect(result).toEqual(ok(true));
    const [closed, elsewhere] = harness.fake.readSessions(ADMIN_ID);
    expect(closed).toMatchObject({
      id: SESSION_ID,
      isActive: false,
      revokedAt: NOW,
      revokeReason: "USER_LOGOUT",
    });
    expect(elsewhere).toMatchObject({ id: OTHER_DEVICE_SESSION_ID, isActive: true });
    expect(sessionsActive(harness, SECOND_ADMIN_ID)).toEqual([true]);
    expect(harness.audit).toEqual([
      expect.objectContaining({
        action: "LOGOUT",
        userId: ADMIN_ID,
        actorType: "ADMIN",
        success: true,
      }),
    ]);
  });

  it("answers success for a session that is already closed, keeps how it was closed and records nothing", async () => {
    const harness = makeHarness();
    const closedAt = new Date(NOW.getTime() - ONE_HOUR_MS);
    harness.fake.seedSession({
      id: SESSION_ID,
      userId: ADMIN_ID,
      isActive: false,
      revokedAt: closedAt,
      revokeReason: "PASSWORD_CHANGED",
    });

    const result = await harness.service.logout(
      tokens.generateRefreshToken(ADMIN_ID, SESSION_ID, false)
    );

    expect(result).toEqual(ok(true));
    expect(harness.fake.readSessions(ADMIN_ID)[0]).toMatchObject({
      isActive: false,
      revokedAt: closedAt,
      revokeReason: "PASSWORD_CHANGED",
    });
    expect(harness.audit).toEqual([]);
  });

  it("answers success for a token past its expiry, whose session renews nothing, and records nothing", async () => {
    const harness = makeHarness();
    const token = tokens.generateRefreshToken(ADMIN_ID, SESSION_ID, false);
    vi.setSystemTime(new Date(NOW.getTime() + 8 * 24 * ONE_HOUR_MS));

    const result = await harness.service.logout(token);

    expect(result).toEqual(ok(true));
    expect(harness.fake.readSessions(ADMIN_ID)[0]).toMatchObject({
      isActive: true,
      revokedAt: null,
    });
    expect(harness.audit).toEqual([]);
  });

  it("leaves the session open when its record cannot be written, so a second sign-out ends it and records it", async () => {
    const harness = makeHarness({ auditFailures: 1 });
    const token = tokens.generateRefreshToken(ADMIN_ID, SESSION_ID, false);

    await expect(harness.service.logout(token)).rejects.toThrow(AUDIT_WRITE_FAILURE);
    const openAfterFailure = sessionsActive(harness, ADMIN_ID);
    const retried = await harness.service.logout(token);

    expect(openAfterFailure).toEqual([true]);
    expect(retried).toEqual(ok(true));
    expect(sessionsActive(harness, ADMIN_ID)).toEqual([false]);
    expect(harness.audit.map((row) => row.action)).toEqual(["LOGOUT"]);
  });

  it.each([
    ["a token nobody signed", () => FORGED_REFRESH_TOKEN],
    [
      "an access token in the place of the refresh token",
      () =>
        tokens.generateAccessToken(
          {
            id: ADMIN_ID,
            email: ADMIN_EMAIL,
            name: "Owner Admin",
            role: "ADMIN",
          } as Parameters<TokenService["generateAccessToken"]>[0],
          SESSION_ID
        ),
    ],
  ])(
    "refuses %s with INVALID_TOKEN, closes nothing and records nothing",
    async (_case: string, token: () => string) => {
      const harness = makeHarness();

      const result = await harness.service.logout(token());

      expect(result).toEqual(err("INVALID_TOKEN"));
      expect(sessionsActive(harness, ADMIN_ID)).toEqual([true]);
      expect(harness.audit).toEqual([]);
    }
  );

  it("closes no session of another administrator", async () => {
    const harness = makeHarness();

    const result = await harness.service.logout(
      tokens.generateRefreshToken(SECOND_ADMIN_ID, SESSION_ID, false)
    );

    expect(result).toEqual(ok(true));
    expect(sessionsActive(harness, ADMIN_ID)).toEqual([true]);
    expect(harness.audit).toEqual([]);
  });
});

describe("AdminAuthService.setupMfa", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the secret, the QR code and the backup codes, also as recovery codes, enrolled for the administrator subject", async () => {
    const harness = makeHarness();

    const result = await harness.service.setupMfa(ADMIN_ID);

    expect(result).toEqual(
      ok({
        secret: MFA_SECRET,
        qrCodeUrl: QR_CODE_URL,
        backupCodes: BACKUP_CODES,
        recoveryCodes: BACKUP_CODES,
      })
    );
    expect(harness.mfa.setupMfa).toHaveBeenCalledWith(ADMIN_SUBJECT);
  });

  it("answers USER_NOT_FOUND for an id no administrator holds and never reaches the MFA service", async () => {
    const harness = makeHarness();

    const result = await harness.service.setupMfa(UNKNOWN_ADMIN_ID);

    expect(result).toEqual(err("USER_NOT_FOUND"));
    expect(harness.mfa.setupMfa).not.toHaveBeenCalled();
  });

  it.each([
    { refusal: "MFA_ALREADY_ENABLED", answer: "INVALID_REQUEST" },
    { refusal: "USER_NOT_FOUND", answer: "USER_NOT_FOUND" },
    { refusal: "DATABASE_ERROR", answer: "INTERNAL_ERROR" },
  ])(
    "answers $answer when the MFA service refuses the enrolment with $refusal",
    async ({ refusal, answer }) => {
      const harness = makeHarness({ mfa: { setupMfa: err(refusal) } });

      const result = await harness.service.setupMfa(ADMIN_ID);

      expect(result).toEqual(err(answer));
    }
  );
});

describe("AdminAuthService.verifyAndEnableMfa", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("enables the second factor once the code verifies, naming the administrator subject and the code", async () => {
    const harness = makeHarness();

    const result = await harness.service.verifyAndEnableMfa(ADMIN_ID, MFA_CODE);

    expect(result).toEqual(ok(true));
    expect(harness.mfa.verifyMfaSetup).toHaveBeenCalledWith(ADMIN_SUBJECT, MFA_CODE);
  });

  it.each([
    { refusal: "INVALID_TOKEN", answer: "MFA_INVALID" },
    { refusal: "USER_NOT_FOUND", answer: "USER_NOT_FOUND" },
    { refusal: "NO_SETUP_IN_PROGRESS", answer: "INVALID_REQUEST" },
    { refusal: "MFA_ALREADY_ENABLED", answer: "INVALID_REQUEST" },
  ])(
    "answers $answer when the MFA service refuses the code with $refusal",
    async ({ refusal, answer }) => {
      const harness = makeHarness({ mfa: { verifyMfaSetup: err(refusal) } });

      const result = await harness.service.verifyAndEnableMfa(ADMIN_ID, MFA_CODE);

      expect(result).toEqual(err(answer));
    }
  );
});

describe("AdminAuthService.disableMfa", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("disables the second factor when the password and the code verify, naming the administrator subject and the code", async () => {
    const harness = makeHarness({ admin: { mfaEnabled: true } });

    const result = await harness.service.disableMfa(ADMIN_ID, CURRENT_PASSWORD, MFA_CODE);

    expect(result).toEqual(ok(true));
    expect(harness.mfa.disableMfa).toHaveBeenCalledWith(ADMIN_SUBJECT, MFA_CODE);
  });

  it("refuses a holder of the session who presents a guessed password with INVALID_CREDENTIALS, and the second factor stays", async () => {
    const harness = makeHarness({ admin: { mfaEnabled: true } });

    const result = await harness.service.disableMfa(ADMIN_ID, GUESSED_PASSWORD, MFA_CODE);

    expect(result).toEqual(err("INVALID_CREDENTIALS"));
    expect(harness.mfa.disableMfa).not.toHaveBeenCalled();
  });

  it("answers INVALID_REQUEST when no second factor is enabled, and the MFA service is not reached", async () => {
    const harness = makeHarness({ admin: { mfaEnabled: false } });

    const result = await harness.service.disableMfa(ADMIN_ID, CURRENT_PASSWORD, MFA_CODE);

    expect(result).toEqual(err("INVALID_REQUEST"));
    expect(harness.mfa.disableMfa).not.toHaveBeenCalled();
  });

  it("answers USER_NOT_FOUND for an id no administrator holds", async () => {
    const harness = makeHarness();

    const result = await harness.service.disableMfa(UNKNOWN_ADMIN_ID, CURRENT_PASSWORD, MFA_CODE);

    expect(result).toEqual(err("USER_NOT_FOUND"));
    expect(harness.mfa.disableMfa).not.toHaveBeenCalled();
  });

  it.each([
    { refusal: "INVALID_TOKEN", answer: "MFA_INVALID" },
    { refusal: "MFA_NOT_ENABLED", answer: "INVALID_REQUEST" },
    { refusal: "USER_NOT_FOUND", answer: "USER_NOT_FOUND" },
    { refusal: "DATABASE_ERROR", answer: "INTERNAL_ERROR" },
  ])(
    "answers $answer when the MFA service refuses the code with $refusal",
    async ({ refusal, answer }) => {
      const harness = makeHarness({
        admin: { mfaEnabled: true },
        mfa: { disableMfa: err(refusal) },
      });

      const result = await harness.service.disableMfa(ADMIN_ID, CURRENT_PASSWORD, MFA_CODE);

      expect(result).toEqual(err(answer));
    }
  );
});

describe("AdminAuthService.getMfaStatus", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers whether the second factor is enabled and how many backup codes remain, for the administrator subject", async () => {
    const harness = makeHarness({
      mfa: { getMfaStatus: ok({ enabled: true, backupCodesCount: 4 }) },
    });

    const result = await harness.service.getMfaStatus(ADMIN_ID);

    expect(result).toEqual(ok({ enabled: true, backupCodesRemaining: 4 }));
    expect(harness.mfa.getMfaStatus).toHaveBeenCalledWith(ADMIN_SUBJECT);
  });

  it.each([
    { refusal: "USER_NOT_FOUND", answer: "USER_NOT_FOUND" },
    { refusal: "DATABASE_ERROR", answer: "INTERNAL_ERROR" },
  ])(
    "answers $answer when the MFA service refuses the read with $refusal",
    async ({ refusal, answer }) => {
      const harness = makeHarness({ mfa: { getMfaStatus: err(refusal) } });

      const result = await harness.service.getMfaStatus(ADMIN_ID);

      expect(result).toEqual(err(answer));
    }
  );
});
