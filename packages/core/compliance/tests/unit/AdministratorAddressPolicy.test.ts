/**
 * @file AdministratorAddressPolicy.test.ts
 * @description Unit tests of the decision on an administrator's address: what the stored allowlist
 *   admits, that a store that fails decides nothing, and that every decision reads the store.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it } from "vitest";
import { AdministratorAddressPolicy } from "../../src/AdministratorAddressPolicy.js";
import {
  InMemorySecuritySettings,
  makeSecuritySettings,
  textRanges,
} from "./securitySettingsDoubles.js";

const OFFICE = "10.0.0.1";
const ELSEWHERE = "203.0.113.9";
const ON = makeSecuritySettings({ ipAllowlistEnabled: true, ipAllowlist: ["10.0.0.0/8"] });

describe("AdministratorAddressPolicy", () => {
  let settings: InMemorySecuritySettings;
  let policy: AdministratorAddressPolicy;

  beforeEach(() => {
    settings = new InMemorySecuritySettings(ON);
    policy = new AdministratorAddressPolicy(settings, textRanges);
  });

  it("admits an address the list covers and refuses one it does not", async () => {
    expect(await policy.admits(OFFICE)).toEqual({ ok: true, value: true });
    expect(await policy.admits(ELSEWHERE)).toEqual({ ok: true, value: false });
  });

  it.each([
    ["is off", makeSecuritySettings({ ipAllowlist: ["10.0.0.0/8"] })],
    ["was never saved", null],
  ])("admits any address while the list %s", async (_state, row) => {
    settings.row = row;

    expect(await policy.admits(ELSEWHERE)).toEqual({ ok: true, value: true });
  });

  it("refuses every address while the list is on and holds no entry", async () => {
    settings.row = makeSecuritySettings({ ipAllowlistEnabled: true, ipAllowlist: [] });

    expect(await policy.admits(OFFICE)).toEqual({ ok: true, value: false });
  });

  it("returns an error when the settings cannot be read", async () => {
    settings.readFailure = "DATABASE_ERROR";

    expect(await policy.admits(OFFICE)).toMatchObject({
      ok: false,
      error: { code: "TRANSIENT_FAILURE" },
    });
  });

  it("applies a change of the stored list on the next decision", async () => {
    const whileOn = await policy.admits(ELSEWHERE);
    settings.row = makeSecuritySettings();
    const onceOff = await policy.admits(ELSEWHERE);
    settings.row = ON;
    const onAgain = await policy.admits(ELSEWHERE);

    expect([whileOn, onceOff, onAgain].map((answer) => answer.ok && answer.value)).toEqual([
      false,
      true,
      false,
    ]);
  });
});
