/**
 * @file turnOffIpAllowlistCommand.test.ts
 * @description Unit tests of the command that turns the IP allowlist off: the one line it prints,
 *   its exit codes, and that it loads nothing before its arguments are right. The composition is
 *   a double that records what was called.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RegisteredError, SECURITY_ERRORS, err, ok } from "@shared/types";
import {
  runTurnOffIpAllowlistCommand,
  type TurnOffIpAllowlistCommand,
} from "../../../src/cli/turnOffIpAllowlistCommand.js";

type Outcome = Awaited<ReturnType<TurnOffIpAllowlistCommand["turnOffIpAllowlist"]["execute"]>>;

describe("runTurnOffIpAllowlistCommand", () => {
  let stdout: string;
  let stderr: string;
  const execute = vi.fn<() => Promise<Outcome>>();
  const connect = vi.fn<() => Promise<void>>();
  const close = vi.fn<() => Promise<void>>();
  const load = vi.fn<() => Promise<TurnOffIpAllowlistCommand>>();

  beforeEach(() => {
    stdout = "";
    stderr = "";
    execute.mockReset().mockResolvedValue(ok({ entries: 3 }));
    connect.mockReset().mockResolvedValue(undefined);
    close.mockReset().mockResolvedValue(undefined);
    load.mockReset().mockResolvedValue({ turnOffIpAllowlist: { execute }, connect, close });
  });

  function run(...args: string[]): Promise<number> {
    return runTurnOffIpAllowlistCommand(
      args,
      {
        stdout: { write: (text) => (stdout += text) },
        stderr: { write: (text) => (stderr += text) },
      },
      load
    );
  }

  it("prints one line, exits 0 and releases what it opened", async () => {
    const exitCode = await run();

    expect([exitCode, stdout, stderr]).toEqual([
      0,
      "The IP allowlist is off and keeps its entries (3): the API applies it from its next request.\n",
      "",
    ]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("exits 1 when the list was already off", async () => {
    execute.mockResolvedValue(err(RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_ALREADY_OFF)));

    expect(await run()).toBe(1);
    expect([stdout, stderr]).toEqual([
      "",
      "Refused: The IP allowlist is already off, so nothing was changed\nCode: IP_ALLOWLIST_ALREADY_OFF\n",
    ]);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("exits 1 and names the class of the cause, never its message, when the write fails", async () => {
    const cause = new TypeError("fixture: a text that names a host");
    execute.mockResolvedValue(
      err(RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_OUTCOME_UNKNOWN, { cause }))
    );

    expect(await run()).toBe(1);
    expect(stderr).toMatch(
      /^Failed: .*\nCause: TypeError\nCode: SECURITY_SETTINGS_OUTCOME_UNKNOWN\n$/
    );
  });

  it("runs nothing and exits 1 when the database cannot be reached", async () => {
    connect.mockRejectedValue(new Error("fixture: refused"));

    expect(await run()).toBe(1);
    expect(stderr).toContain("Code: DATABASE_UNREACHABLE\n");
    expect(execute).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("exits 1 when the use case raises, and says the outcome is not known", async () => {
    execute.mockRejectedValue(new Error("fixture: raised"));

    expect(await run()).toBe(1);
    expect(stderr).toContain("Code: IP_ALLOWLIST_TURN_OFF_NO_ANSWER\n");
  });

  it("exits 1 when the environment is not the API's", async () => {
    load.mockRejectedValue(new Error("fixture: no environment"));

    expect(await run()).toBe(1);
    expect(stderr).toContain("Code: IP_ALLOWLIST_COMMAND_SETUP_FAILED\n");
  });

  it("keeps the outcome's exit code when only the release fails", async () => {
    close.mockRejectedValue(new Error("fixture: not released"));

    expect(await run()).toBe(0);
    expect(stdout).toMatch(/^The IP allowlist is off/);
    expect(stderr).toContain("Code: IP_ALLOWLIST_COMMAND_CLOSE_FAILED\n");
  });

  it("prints its help, which offers no way to turn the list on, and loads nothing", async () => {
    expect(await run("--help")).toBe(0);
    expect(stdout).toMatch(/^Usage: turn-off-ip-allowlist\n/);
    expect(stdout).not.toMatch(/turn(s|-| )?on\b/i);
    expect(load).not.toHaveBeenCalled();
  });

  it.each([["--on"], ["--enable"], ["on"], ["--help=yes"]])(
    "refuses the argument %s with exit code 2, and loads nothing",
    async (argument) => {
      expect(await run(argument)).toBe(2);
      expect(stderr).toContain("Code: IP_ALLOWLIST_COMMAND_ARGUMENT_UNKNOWN\n");
      expect(load).not.toHaveBeenCalled();
    }
  );
});
