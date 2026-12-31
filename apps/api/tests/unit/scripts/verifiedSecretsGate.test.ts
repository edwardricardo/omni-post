/**
 * @file verifiedSecretsGate.test.ts
 * @description Pins `scripts/testing/verified-secrets-gate.mjs`, the nightly scan for credentials of
 *   the history that still work: which answers of TruffleHog are clean, a finding or an incomplete
 *   scan, what a public log and a public issue may say, and the one issue it keeps. `git`,
 *   `trufflehog` and `gh` are doubles handed to the gate; the last cases run the script as a
 *   process whose `PATH` is one scratch directory with stand-ins for `git` and `trufflehog`, so no
 *   case scans anything or reaches the network.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** What a finished command leaves the gate. */
interface Answer {
  readonly status: number | null;
  readonly stdout: string;
  readonly end: string;
}

/** One command the gate ran. */
interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

const SCRIPT = path.join(
  findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url))),
  "scripts/testing/verified-secrets-gate.mjs"
);
/** What the suite reads of the gate. */
interface GateModule {
  readonly EXIT: Readonly<Record<"CLEAN" | "FOUND" | "USAGE" | "INCOMPLETE", number>>;
  readonly LABEL: { readonly name: string };
  readonly SCAN: readonly string[];
  readonly TITLE: string;
  readonly pointsNowherePublic: (raw: unknown) => boolean;
  readonly runCommand: (
    command: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
    limit?: number
  ) => Answer;
  readonly runGate: (input: {
    readonly argv: readonly string[];
    readonly run: (command: string, args: readonly string[], env: NodeJS.ProcessEnv) => Answer;
    readonly gh: (args: readonly string[]) => string;
    readonly env: NodeJS.ProcessEnv;
    readonly now: number;
  }) => { readonly exitCode: number; readonly lines: readonly string[] };
}

const { EXIT, LABEL, SCAN, TITLE, pointsNowherePublic, runCommand, runGate } = (await import(
  SCRIPT
)) as GateModule;

const SECRET_FILE = "apps/api/src/leaked.ts";
const NOW = Date.UTC(2026, 11, 30, 3, 0, 0);

/** A report line as TruffleHog prints one with `--json`. */
const makeFinding = (overrides: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ DetectorName: "Stripe", Verified: true, Raw: "the-value", SourceMetadata: { file: SECRET_FILE }, ...overrides })}\n`;

const makeAnswer = (overrides: Partial<Answer> = {}): Answer => ({
  status: 0,
  stdout: "",
  end: `exit ${String(overrides.status ?? 0)}`,
  ...overrides,
});

describe("verified-secrets gate", () => {
  let calls: Call[];
  let ghCalls: string[][];

  beforeEach(() => {
    calls = [];
    ghCalls = [];
  });

  /** Runs the gate with the planned answers; `issues` is what the label's listings return. */
  const run = ({
    scan = makeAnswer(),
    shallow = makeAnswer({ stdout: "false\n" }),
    argv = [] as string[],
    issues = "[]",
  } = {}) =>
    runGate({
      argv,
      run: (command, args, env) => {
        calls.push({ command, args, env });
        return command === "git" ? shallow : scan;
      },
      gh: (args) => {
        ghCalls.push([...args]);
        return issues;
      },
      env: { PATH: "/bin", GH_TOKEN: "token-a", GITHUB_TOKEN: "token-b" },
      now: NOW,
    });

  it("exits 0 when the scan covers the history and reports nothing", () => {
    const { exitCode, lines } = run();

    expect(exitCode).toBe(EXIT.CLEAN);
    expect(lines).toEqual([
      "verified-secrets: the whole history was read and holds no working credential (0 URL(s) to a host with no public address set aside).",
    ]);
  });

  it("exits 1 with the count of findings when a credential still works", () => {
    const { exitCode, lines } = run({
      scan: makeAnswer({ status: 183, stdout: makeFinding() + makeFinding() }),
    });

    expect(exitCode).toBe(EXIT.FOUND);
    expect(lines[0]).toMatch(/^::error title=.*::2 finding\(s\)\./);
  });

  it("prints no file, detector or value of a finding", () => {
    const { lines } = run({ scan: makeAnswer({ status: 183, stdout: makeFinding() }) });

    expect(lines.join("\n")).not.toMatch(/leaked|Stripe|the-value/);
  });

  it.each([
    ["the exit is another error", makeAnswer({ status: 1 })],
    ["a signal ended it or it never started", makeAnswer({ status: null })],
    ["it exits 183 with an empty report", makeAnswer({ status: 183 })],
    ["a line of the report is not JSON", makeAnswer({ status: 183, stdout: "not json\n" })],
    ["a line of the report is not a finding", makeAnswer({ status: 183, stdout: "{}\n" })],
    [
      "it exits 0 with a report that is not empty",
      makeAnswer({ stdout: makeFinding({ Verified: false, Raw: "postgres://u:p@db:5432/a" }) }),
    ],
  ])("exits 3 when %s", (_reason, scan) => {
    const { exitCode, lines } = run({ scan });

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(lines[0]).toContain(`TruffleHog did not finish reading the history (${scan.end})`);
  });

  it("exits 3 with the count of the findings no provider confirmed or refused", () => {
    const { exitCode, lines } = run({
      scan: makeAnswer({ status: 183, stdout: makeFinding({ Verified: false }) }),
    });

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(lines[0]).toContain("1 finding(s) could not be checked with their provider");
    expect(lines.join("\n")).not.toMatch(/leaked|Stripe|the-value/);
  });

  it("exits 0 and counts an unchecked URL whose host has no public address", () => {
    const { exitCode, lines } = run({
      scan: makeAnswer({
        status: 183,
        stdout: makeFinding({ Verified: false, Raw: "postgresql://user:pass@host:5432/db" }),
      }),
    });

    expect(exitCode).toBe(EXIT.CLEAN);
    expect(lines[0]).toContain("(1 URL(s) to a host with no public address set aside)");
  });

  it("exits 1 for a credential that works, whatever its host", () => {
    const { exitCode } = run({
      scan: makeAnswer({
        status: 183,
        stdout: makeFinding({ Raw: "postgresql://user:pass@host:5432/db" }),
      }),
    });

    expect(exitCode).toBe(EXIT.FOUND);
  });

  it.each([
    ["postgresql://u:p@db:5432/a", true],
    ["https://u:p@host.test/a", true],
    ["postgres://u:p@db.example.com:5432/a", true],
    ["postgres://u:p@db.internal:5432/a", true],
    ["postgres://u:p@db.supabase.co:5432/a", false],
    ["postgres://u:p@notexample.com:5432/a", false],
    ["postgres://u:p@203.0.113.7:5432/a", false],
    ["postgres://u:p@3405803783:5432/a", false],
    ["postgres://u:p@[2001:db8::7]:5432/a", false],
    ["mongodb://u:p@cluster.supabase.co,db.internal/a", false],
    ["mongodb://u:p@cluster.supabase.co,db.example.com/a", false],
    ["foo://u:p@supabase.co%2Fa.test", false],
    ["postgres://u:p@db:5432/a?host=db.supabase.co", false],
    ["the-value", false],
    [undefined, false],
  ])("reads the host of %s as without a public address: %s", (raw, expected) => {
    expect(pointsNowherePublic(raw)).toBe(expected);
  });

  it("exits 1 when a scan that failed midway had already reported a finding", () => {
    const { exitCode } = run({
      scan: makeAnswer({ status: 1, stdout: `not json\n${makeFinding()}` }),
    });

    expect(exitCode).toBe(EXIT.FOUND);
  });

  it.each([
    ["is shallow", makeAnswer({ stdout: "true\n" })],
    ["cannot be read", makeAnswer({ status: 128, stdout: "" })],
  ])("exits 3 without a scan when the checkout %s", (_reason, shallow) => {
    const { exitCode } = run({ shallow });

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(calls.map(({ command }) => command)).toEqual(["git"]);
  });

  it("asks TruffleHog to fail on findings and on scan errors, and never to update itself", () => {
    run();

    expect(calls.at(-1)).toMatchObject({ command: "trufflehog", args: SCAN });
    expect(SCAN).toEqual([
      "git",
      "file://.",
      "--results=verified,unknown",
      "--json",
      "--fail",
      "--fail-on-scan-errors",
      "--no-update",
    ]);
  });

  it("keeps the GitHub token out of the scan's environment", () => {
    run();

    expect(calls.map(({ env }) => env)).toEqual([{ PATH: "/bin" }, { PATH: "/bin" }]);
  });

  it("exits 2 and runs nothing on an argument it does not know", () => {
    const { exitCode } = run({ argv: ["--quiet"] });

    expect(exitCode).toBe(EXIT.USAGE);
    expect(calls).toEqual([]);
  });

  it("calls no GitHub without --remind", () => {
    run({ scan: makeAnswer({ status: 183, stdout: makeFinding() }) });

    expect(ghCalls).toEqual([]);
  });

  it("opens the issue on a red scan, with nothing the scan read", () => {
    const { exitCode, lines } = run({
      argv: ["--remind"],
      scan: makeAnswer({ status: 183, stdout: makeFinding() }),
    });

    const created = ghCalls.find((args) => args[0] === "issue" && args[1] === "create");
    expect(created).toEqual(expect.arrayContaining(["--title", TITLE, "--label", LABEL.name]));
    expect(created?.join("\n")).not.toMatch(/leaked|Stripe|the-value/);
    expect(lines).toContain(`open: ${TITLE}`);
    expect(exitCode).toBe(EXIT.FOUND);
  });

  it("opens the issue, and closes none, on an incomplete scan", () => {
    const { exitCode } = run({ argv: ["--remind"], scan: makeAnswer({ status: 1 }) });

    expect(ghCalls.some((args) => args[0] === "issue" && args[1] === "create")).toBe(true);
    expect(ghCalls.some((args) => args[1] === "close")).toBe(false);
    expect(exitCode).toBe(EXIT.INCOMPLETE);
  });

  it("closes its own issue, and no other of the label, on a clean scan", () => {
    const { exitCode } = run({
      argv: ["--remind"],
      issues: JSON.stringify([
        { number: 7, title: TITLE },
        { number: 8, title: "Another issue" },
      ]),
    });

    expect(ghCalls.filter((args) => args[1] === "close")).toEqual([
      ["issue", "close", "7", "--comment", "Clean on 2026-12-30."],
    ]);
    expect(exitCode).toBe(EXIT.CLEAN);
  });

  it.each([
    ["3 on a clean scan", makeAnswer(), EXIT.INCOMPLETE],
    ["1 on a finding", makeAnswer({ status: 183, stdout: makeFinding() }), EXIT.FOUND],
  ])("exits %s when the issue cannot be kept", (_exit, scan, expected) => {
    const { exitCode, lines } = run({ argv: ["--remind"], scan, issues: "not json" });

    expect(exitCode).toBe(expected);
    expect(lines.at(-1)).toMatch(/^::error title=The secret scan's issue was not kept::/);
  });
});

describe("verified-secrets gate, as a process", () => {
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(path.join(tmpdir(), "verified-secrets-"));
  });
  afterEach(() => {
    rmSync(bin, { recursive: true, force: true });
  });

  /** Writes a stand-in command that prints on both streams and exits as planned. */
  const standIn = (name: string, { status, stdout }: { status: number; stdout: string }) => {
    writeFileSync(
      path.join(bin, name),
      `#!/bin/sh\nprintf '%s' '${stdout}'\necho "${SECRET_FILE}" >&2\nexit ${String(status)}\n`,
      { mode: 0o755 }
    );
  };
  const start = () =>
    spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { PATH: bin }, cwd: bin });

  it("exits 1 and prints on neither stream what TruffleHog said", () => {
    standIn("git", { status: 0, stdout: "false" });
    standIn("trufflehog", { status: 183, stdout: makeFinding() });

    const { status, stdout, stderr } = start();

    expect(status).toBe(EXIT.FOUND);
    expect(stdout).toContain("1 finding(s)");
    expect(stdout + stderr).not.toMatch(/leaked|Stripe|the-value/);
  });

  it("exits 3 when there is no TruffleHog to start", () => {
    standIn("git", { status: 0, stdout: "false" });

    const { status, stdout } = start();

    expect(status).toBe(EXIT.INCOMPLETE);
    expect(stdout).toContain("(ENOENT)");
  });

  it("names the signal that ended a command from outside", () => {
    const killed = ["-e", 'process.kill(process.pid, "SIGKILL");'];

    expect(runCommand(process.execPath, killed, {})).toEqual({
      status: null,
      stdout: "",
      end: "SIGKILL",
    });
  });

  it("ends a command that never ends, and says it ran out of time", () => {
    const endless = ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'];

    expect(runCommand(process.execPath, endless, {}, 200)).toEqual({
      status: null,
      stdout: "",
      end: "ETIMEDOUT",
    });
  });
});
