/**
 * @file performanceRunnerDependencies.test.ts
 * @description Pins what `performance/scripts/run-performance-tests.sh`, the script
 *   `pnpm perf:test` starts, tells its reader when no `tsx` is on `PATH`: it stops with exit 1,
 *   names the install of the workspace and the root command that runs the script with the
 *   workspace's `tsx`, and advises no global install. Each case runs the script with the bash its
 *   shebang names, in a scratch working directory, with the `report` command: every command but
 *   `help` checks its dependencies before anything else, and the step after the check in `report`
 *   writes only under the working directory. The child's environment is a `PATH` alone, one
 *   scratch directory holding stand-ins for `k6`, `node` and `date` and no `tsx`, so no case can
 *   start a tool from outside its scratch or reach the network.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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

/** The stamp the `date` stand-in prints for the format the script's log lines ask for. */
const LOG_STAMP = "2026-01-01 00:00:00";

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

/**
 * Stands in for an external command: it answers its planned call and refuses any other by name
 * with exit 64. The script only asks `command -v` whether `k6` and `node` exist, so their
 * stand-ins plan no call.
 */
const makeStandIn = (name: string, planned: PlannedCall | null = null): string =>
  [
    "#!/bin/sh",
    ...(planned === null
      ? []
      : [`if [ "$*" = '${planned.args}' ]; then printf '%s\\n' '${planned.stdout}'; exit 0; fi`]),
    `echo "${name} stand-in: unplanned call: $*" >&2`,
    "exit 64",
    "",
  ].join("\n");

let scratch = "";

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "performance-runner-test-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

/** Runs the script's `report` command once, with no `tsx` anywhere on its `PATH`. */
const runWithoutTsx = (): ScriptRun => {
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "k6"), makeStandIn("k6"), { mode: 0o755 });
  writeFileSync(path.join(bin, "node"), makeStandIn("node"), { mode: 0o755 });
  writeFileSync(
    path.join(bin, "date"),
    makeStandIn("date", { args: "+%Y-%m-%d %H:%M:%S", stdout: LOG_STAMP }),
    { mode: 0o755 }
  );
  const result = spawnSync(BASH, [PERFORMANCE_SCRIPT, "report"], {
    cwd: scratch,
    encoding: "utf8",
    env: { PATH: bin },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

describe("performance/scripts/run-performance-tests.sh without tsx", () => {
  it("exits 1 naming pnpm install and pnpm perf:test", () => {
    const run = runWithoutTsx();

    expect(run.status).toBe(1);
    expect(run.stdout).toContain("pnpm install");
    expect(run.stdout).toContain("pnpm perf:test");
  });

  it("exits 1 at the tsx check advising no global install", () => {
    const run = runWithoutTsx();

    expect(run.status).toBe(1);
    expect(run.stdout).toContain("tsx");
    expect(`${run.stdout}${run.stderr}`).not.toContain("install -g");
  });
});
