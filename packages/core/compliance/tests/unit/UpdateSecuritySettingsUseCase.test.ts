/**
 * @file UpdateSecuritySettingsUseCase.test.ts
 * @description Unit tests of the save of the security settings: the range of each policy, what an
 *   entry of the allowlist may be, that a list that is turned on, or changed while it is on, covers
 *   the address of whoever saves it, and that a save decided on a list another save replaced
 *   writes nothing. The stores hold their rows in memory.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { SecuritySettings } from "@core/domain/repositories/SecuritySettingsRepository.js";
import {
  UpdateSecuritySettingsUseCase,
  type SecuritySettingsChanges,
} from "../../src/UpdateSecuritySettingsUseCase.js";
import {
  InMemoryAuditLog,
  InMemorySecuritySettings,
  makeSecuritySettings,
  makeUnitOfWork,
  textRanges,
} from "./securitySettingsDoubles.js";

const CALLER = "10.0.0.7";
const COVERS_CALLER = ["10.0.0.0/24"];
const EXCLUDES_CALLER = ["198.51.100.0/24"];

describe("UpdateSecuritySettingsUseCase", () => {
  let settings: InMemorySecuritySettings;
  let auditLog: InMemoryAuditLog;

  beforeEach(() => {
    settings = new InMemorySecuritySettings();
    auditLog = new InMemoryAuditLog();
  });

  /** Saves the changes as the administrator at the caller's address. */
  function save(changes: SecuritySettingsChanges, unitOfWork = makeUnitOfWork(settings)) {
    return new UpdateSecuritySettingsUseCase(settings, auditLog, textRanges, unitOfWork).execute({
      changes,
      updatedBy: "admin-1",
      callerAddress: CALLER,
    });
  }

  /** Puts a stored allowlist in place before the save. */
  function stored(ipAllowlistEnabled: boolean, ipAllowlist: string[]): SecuritySettings {
    const row = makeSecuritySettings({ ipAllowlistEnabled, ipAllowlist });
    settings.row = row;
    return row;
  }

  const EXCLUDED = {
    ok: false,
    error: { code: "IP_ALLOWLIST_EXCLUDES_CALLER", params: { address: CALLER } },
  };

  it("stores the changes, names who made them and records them", async () => {
    const saved = await save({ require2FA: true, maxLoginAttempts: 3 });

    expect(saved).toEqual({ ok: true, value: undefined });
    expect(settings.row).toMatchObject({
      require2FA: true,
      maxLoginAttempts: 3,
      updatedBy: "admin-1",
    });
    expect(auditLog.records).toEqual([
      {
        action: "SECURITY_SETTINGS_UPDATED",
        actorType: "ADMIN",
        userId: "admin-1",
        resource: "security_settings",
        resourceId: "security-singleton",
        details: {
          category: "SECURITY",
          severity: "MEDIUM",
          require2FA: true,
          maxLoginAttempts: 3,
        },
        success: true,
      },
    ]);
  });

  it("creates the row of an installation that never saved its settings", async () => {
    settings.row = null;

    expect(await save({ requireUppercase: true })).toMatchObject({ ok: true });
    expect(settings.row).toMatchObject({ id: "security-singleton", requireUppercase: true });
  });

  it.each([
    ["a session timeout under 15 minutes", { sessionTimeoutMinutes: 14 }],
    ["a session timeout over a week", { sessionTimeoutMinutes: 10_081 }],
    ["fewer than 3 sign-in attempts", { maxLoginAttempts: 2 }],
    ["more than 20 sign-in attempts", { maxLoginAttempts: 21 }],
    ["a password length under 6", { passwordMinLength: 5 }],
    ["a password length over 128", { passwordMinLength: 129 }],
  ])("refuses %s and writes nothing", async (_what, changes) => {
    const before = settings.row;

    expect(await save(changes)).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(settings.row).toBe(before);
    expect(auditLog.records).toEqual([]);
  });

  it.each([
    [{ sessionTimeoutMinutes: 15, maxLoginAttempts: 3, passwordMinLength: 6 }],
    [{ sessionTimeoutMinutes: 10_080, maxLoginAttempts: 20, passwordMinLength: 128 }],
  ])("accepts each policy at its bound: %o", async (changes) => {
    expect(await save(changes)).toEqual({ ok: true, value: undefined });
    expect(settings.row).toMatchObject(changes);
  });

  it.each([
    ["while the list is off", false],
    ["while the list is on", true],
  ])("refuses an entry that is neither an address nor a range, %s", async (_state, enabled) => {
    const before = stored(enabled, COVERS_CALLER);

    const refused = await save({ ipAllowlist: ["10.0.0.0/24", "office"] });

    expect(refused).toMatchObject({
      ok: false,
      error: { code: "IP_ALLOWLIST_ENTRY_INVALID", params: { position: 2 } },
    });
    expect(settings.row).toBe(before);
  });

  it.each<[string, boolean, string[], SecuritySettingsChanges]>([
    [
      "turning it on with a list that leaves the caller out",
      false,
      [],
      { ipAllowlistEnabled: true, ipAllowlist: EXCLUDES_CALLER },
    ],
    [
      "turning on the stored list that leaves the caller out",
      false,
      EXCLUDES_CALLER,
      { ipAllowlistEnabled: true },
    ],
    [
      "turning it on with an empty list",
      false,
      COVERS_CALLER,
      { ipAllowlistEnabled: true, ipAllowlist: [] },
    ],
    [
      "changing it while it is on to a list that leaves the caller out",
      true,
      COVERS_CALLER,
      { ipAllowlist: EXCLUDES_CALLER },
    ],
    ["emptying it while it is on", true, COVERS_CALLER, { ipAllowlist: [] }],
  ])("refuses %s, and names the caller's address", async (_what, enabled, list, changes) => {
    const before = stored(enabled, list);

    expect(await save(changes)).toMatchObject(EXCLUDED);
    expect(settings.row).toBe(before);
    expect(auditLog.records).toEqual([]);
  });

  it.each<[string, boolean, string[], SecuritySettingsChanges]>([
    [
      "turning it on with a list that covers the caller",
      false,
      [],
      { ipAllowlistEnabled: true, ipAllowlist: COVERS_CALLER },
    ],
    [
      "changing it while it is on to a list that still covers the caller",
      true,
      COVERS_CALLER,
      { ipAllowlist: [CALLER, "198.51.100.0/24"] },
    ],
    [
      "saving a list that leaves the caller out while it stays off",
      false,
      [],
      { ipAllowlist: EXCLUDES_CALLER },
    ],
    [
      "turning it off with a list that leaves the caller out",
      true,
      COVERS_CALLER,
      { ipAllowlistEnabled: false, ipAllowlist: EXCLUDES_CALLER },
    ],
  ])("accepts %s", async (_what, enabled, list, changes) => {
    stored(enabled, list);

    expect(await save(changes)).toEqual({ ok: true, value: undefined });
    expect(settings.row).toMatchObject(changes);
  });

  it("asks nothing of the caller's address when the list is saved as it was", async () => {
    stored(true, EXCLUDES_CALLER);

    expect(
      await save({
        ipAllowlistEnabled: true,
        ipAllowlist: [...EXCLUDES_CALLER],
        require2FA: true,
      })
    ).toEqual({ ok: true, value: undefined });
    expect(settings.row).toMatchObject({ require2FA: true });
  });

  it.each([
    ["replaced the list", { ipAllowlist: EXCLUDES_CALLER }],
    ["changed another setting", { ipAllowlist: COVERS_CALLER, require2FA: true }],
  ])("writes nothing when another save %s since the read", async (_what, change) => {
    const read = stored(false, COVERS_CALLER);
    const written = makeSecuritySettings({
      ...change,
      updatedAt: new Date(read.updatedAt.getTime() + 1),
    });
    settings.afterRead = () => {
      settings.row = written;
    };

    expect(await save({ ipAllowlistEnabled: true })).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_CHANGED_SINCE_READ" },
    });
    expect(settings.row).toMatchObject({ ipAllowlistEnabled: false });
    expect(auditLog.records).toEqual([]);
  });

  it("returns the read's own code when the settings cannot be read", async () => {
    settings.readFailure = "DATABASE_ERROR";

    expect(await save({ require2FA: true })).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_READ_FAILED" },
    });
  });

  it("returns the write's own code when the settings cannot be written", async () => {
    settings.writeFailure = "DATABASE_ERROR";

    expect(await save({ require2FA: true })).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_WRITE_FAILED" },
    });
  });

  it("changes nothing when the audit record cannot be written", async () => {
    const before = settings.row;
    auditLog.failure = new Error("fixture: the audit log raised");

    expect(await save({ require2FA: true })).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_AUDIT_WRITE_FAILED", cause: auditLog.failure },
    });
    expect(settings.row).toBe(before);
  });

  it("says that the outcome is unknown when the transaction itself fails", async () => {
    const failure = new Error("fixture: the commit raised");

    expect(await save({ require2FA: true }, makeUnitOfWork(settings, failure))).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_OUTCOME_UNKNOWN", cause: failure },
    });
  });
});
