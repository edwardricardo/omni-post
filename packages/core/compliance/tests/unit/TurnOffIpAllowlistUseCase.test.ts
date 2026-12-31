/**
 * @file TurnOffIpAllowlistUseCase.test.ts
 * @description Unit tests of the operator's way out of the allowlist: it turns the list off and
 *   keeps its entries, records it with no person as the actor, and says so when it changed
 *   nothing.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it } from "vitest";
import { TurnOffIpAllowlistUseCase } from "../../src/TurnOffIpAllowlistUseCase.js";
import {
  InMemoryAuditLog,
  InMemorySecuritySettings,
  makeSecuritySettings,
  makeUnitOfWork,
} from "./securitySettingsDoubles.js";

const ENTRIES = ["10.0.0.0/24", "198.51.100.7"];
const ON = makeSecuritySettings({
  ipAllowlistEnabled: true,
  ipAllowlist: ENTRIES,
  require2FA: true,
  updatedBy: "admin-1",
});

describe("TurnOffIpAllowlistUseCase", () => {
  let settings: InMemorySecuritySettings;
  let auditLog: InMemoryAuditLog;

  beforeEach(() => {
    settings = new InMemorySecuritySettings(ON);
    auditLog = new InMemoryAuditLog();
  });

  function turnOff() {
    return new TurnOffIpAllowlistUseCase(settings, auditLog, makeUnitOfWork(settings)).execute();
  }

  it("turns the list off, keeps its entries and every other setting, and names no person", async () => {
    const done = await turnOff();

    expect(done).toEqual({ ok: true, value: undefined });
    expect(settings.row).toMatchObject({
      ipAllowlistEnabled: false,
      ipAllowlist: ENTRIES,
      require2FA: true,
      updatedBy: null,
    });
    expect(auditLog.records).toEqual([
      {
        action: "IP_ALLOWLIST_TURNED_OFF",
        actorType: "SYSTEM",
        resource: "security_settings",
        resourceId: ON.id,
        details: { category: "SECURITY", severity: "HIGH", task: "turn-off-ip-allowlist" },
        success: true,
      },
    ]);
  });

  it.each([
    ["is off", makeSecuritySettings({ ipAllowlist: ENTRIES })],
    ["was never saved", null],
  ])("changes nothing, and says so, when the list %s", async (_state, row) => {
    settings.row = row;

    expect(await turnOff()).toMatchObject({
      ok: false,
      error: { code: "IP_ALLOWLIST_ALREADY_OFF" },
    });
    expect(settings.row).toBe(row);
    expect(auditLog.records).toEqual([]);
  });

  it("changes nothing when an administrator saved the settings meanwhile", async () => {
    const replaced = makeSecuritySettings({
      ipAllowlistEnabled: true,
      ipAllowlist: ["192.0.2.0/24"],
      updatedAt: new Date(ON.updatedAt.getTime() + 1),
    });
    settings.afterRead = () => {
      settings.row = replaced;
    };

    expect(await turnOff()).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_CHANGED_SINCE_READ" },
    });
    expect(auditLog.records).toEqual([]);
  });

  it("leaves the list on when the audit record cannot be written", async () => {
    auditLog.failure = new Error("fixture: the audit log raised");

    expect(await turnOff()).toMatchObject({
      ok: false,
      error: { code: "SECURITY_SETTINGS_AUDIT_WRITE_FAILED" },
    });
    expect(settings.row).toBe(ON);
  });
});
