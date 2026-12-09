/**
 * @file performanceRunnerDependencies.test.ts
 * @description Pins what `performance/scripts/run-performance-tests.sh`, the script
 *   `pnpm perf:test` starts, does when no `tsx` is on `PATH`: it stops with exit 1 at its
 *   dependency check, having started nothing but the `date` of its log line, and prints one line
 *   whose whole advice is the install of the workspace and the root command that runs the script
 *   with the workspace's `tsx`, with no global install. Each case runs the script with the bash its
 *   shebang names, in a scratch working directory, with the `report` command: every command but
 *   `help` checks its dependencies before anything else, and the step after the check in `report`
 *   writes only under the working directory. The child's environment is a `PATH` alone, one
 *   scratch directory holding stand-ins for `k6`, `node` and `date` and no `tsx`; each stand-in
 *   records its calls in the scratch directory, so no case can start a tool from outside its
 *   scratch or reach the network, and a case can tell what the script started.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const PERFORMANCE_SCRIPT = path.join(
  REPO_ROOT,
  "performance",
  "scripts",
  "run-performance-tests.sh"
);

/** The interpreter the script's shebang names; the child's `PATH` cannot find one. */
const BASH = "/bin/bash";

/** The format the script's log lines hand `date`, as one argument. */
const LOG_FORMAT = "+%Y-%m-%d %H:%M:%S";

/** The stamp the `date` stand-in prints for the format the script's log lines ask for. */
const LOG_STAMP = "2026-01-01 00:00:00";

/** The colour codes the script's `error` helper wraps its message in. */
const RED = "\u001b[0;31m";
const RESET = "\u001b[0m";

/** The one line the script prints when no `tsx` is on `PATH`, colour codes included. */
const MISSING_TSX_LINE =
  `${RED}❌ tsx is not on PATH. Install the workspace with 'pnpm install' and start this script ` +
  `with 'pnpm perf:test', which runs it with the workspace's tsx.${RESET}`;

/** A command a stand-in answers: the arguments it plans for and what it prints for them. */
interface PlannedCall {
  readonly args: string;
  readonly stdout: string;
}

/** The script's exit code and both of its streams. */
interface ScriptRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

let scratch = "";

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "performance-runner-test-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const callsLog = (): string => path.join(scratch, "calls.log");

/**
 * Stands in for an external command: it records each call as its name and arguments in the calls
 * log, answers its planned call and refuses any other by name with exit 64. The script only asks
 * `command -v` whether `k6` and `node` exist, so their stand-ins plan no call.
 */
const makeStandIn = (name: string, planned: PlannedCall | null = null): string =>
  [
    "#!/bin/sh",
    `printf '%s\\n' "${name} $*" >> '${callsLog()}'`,
    ...(planned === null
      ? []
      : [`if [ "$*" = '${planned.args}' ]; then printf '%s\\n' '${planned.stdout}'; exit 0; fi`]),
    `echo "${name} stand-in: unplanned call: $*" >&2`,
    "exit 64",
    "",
  ].join("\n");

/** Runs the script's `report` command once, with no `tsx` anywhere on its `PATH`. */
const runWithoutTsx = (): ScriptRun => {
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "k6"), makeStandIn("k6"), { mode: 0o755 });
  writeFileSync(path.join(bin, "node"), makeStandIn("node"), { mode: 0o755 });
  writeFileSync(
    path.join(bin, "date"),
    makeStandIn("date", { args: LOG_FORMAT, stdout: LOG_STAMP }),
    { mode: 0o755 }
  );
  const result = spawnSync(BASH, [PERFORMANCE_SCRIPT, "report"], {
    cwd: scratch,
    encoding: "utf8",
    env: { PATH: bin },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

/** Each call a stand-in received, as its name and arguments, in order. */
const standInCalls = (): string[] =>
  existsSync(callsLog()) ? readFileSync(callsLog(), "utf8").trimEnd().split("\n") : [];

const lastLine = (text: string): string => text.trimEnd().split("\n").at(-1) ?? "";

describe("performance/scripts/run-performance-tests.sh without tsx", () => {
  it("exits 1 on one line whose whole advice is pnpm install and pnpm perf:test", () => {
    const run = runWithoutTsx();

    expect(run.status).toBe(1);
    expect(lastLine(run.stdout)).toBe(MISSING_TSX_LINE);
  });

  it("exits 1 at the tsx check advising no global install", () => {
    const run = runWithoutTsx();

    expect(run.status).toBe(1);
    expect(run.stdout).toContain("tsx");
    expect(`${run.stdout}${run.stderr}`).not.toContain("install -g");
  });

  it("starts nothing but the date of its log line before it stops at the dependency check", () => {
    const run = runWithoutTsx();

    expect(standInCalls()).toEqual([`date ${LOG_FORMAT}`]);
    // A command with no stand-in leaves no record of its call: the shell reports it on standard
    // error, in words that depend on the shell and its locale, so the stream is held empty.
    expect(run.stderr).toBe("");
  });
});
