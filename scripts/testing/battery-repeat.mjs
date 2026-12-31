// @ts-check
/**
 * @file battery-repeat.mjs
 * @description Runs again and again every test of every Vitest file the branch adds or modifies, as
 *   the battery's step `repeat`. A test that passes once and fails once in a while is a failing test,
 *   and one run of the suite cannot show it; the file a branch writes is where such a test enters.
 *
 *   The files are the paths that differ from the merge base of `HEAD` and `origin/main`, untracked
 *   ones included. The reach engine (`packages/test-contracts`) says which config collects each, and
 *   each config runs its own files, from its own directory: once, which measures each file, and then
 *   again in one process with `--repeats`, by which Vitest runs a test's body and its `beforeEach` and
 *   `afterEach` hooks as many times more, and one failure among them fails the test
 *   (https://vitest.dev/config/repeats). `beforeAll` runs once in each process, so a test that passes
 *   only on the state a `beforeAll` left untouched fails here: it depends on running first.
 *
 *   A file runs ten times in total, and a slow one fewer ({@link RUNS_BY_SECONDS}), because ten runs
 *   of a file that takes minutes would outlast the rest of the battery. The log prints what each file
 *   took and how many runs it gets.
 *
 *   A file another runner owns (node:test, Playwright, k6) is named and not run. A story is no test
 *   file: the stories' steps run it. The run is RED when a test fails in any run, when a changed test
 *   file has no collector, when Vitest ran no test of a file it was given, and when git or the reach
 *   engine could not be read.
 *
 *   Usage: `node scripts/testing/battery-repeat.mjs`. Exit codes: 0 every test passed in every run, or
 *   the branch changes no Vitest test file; 1 anything else.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { baseCommit, changedPaths, repositoryRoot } from "./lib/battery-change.mjs";
import { CANONICAL_TEST_SHAPED } from "./lib/ledger-core.mjs";
import { reachLabels, reachReport } from "./lib/reach-report.mjs";
import { isEntryPoint } from "./lib/script-entry.mjs";
import { escapeControls } from "./lib/terminal-text.mjs";

/**
 * How many runs a file gets in total, by the seconds its tests took in the first one: the first row
 * whose limit it does not pass. Giving a new test up to ten runs, and sparing the slow ones because
 * repeating them delays the pipeline, is how Datadog's Early Flake Detection works, which leaves out
 * a test slower than five minutes
 * (https://docs.datadoghq.com/tests/flaky_test_management/early_flake_detection). The limits and the
 * counts of the slower rows are this repository's own choice, and no file is left out.
 */
const RUNS_BY_SECONDS = Object.freeze([
  { upTo: 60, runs: 10 },
  { upTo: 180, runs: 5 },
  { upTo: Infinity, runs: 3 },
]);
const VITEST = "vitest:";

/** @param {string} line */
function print(line) {
  process.stdout.write(`battery-repeat: ${escapeControls(line)}\n`);
}

/**
 * @function runsFor
 * @description Says how many times a file runs in total.
 * @param {number} seconds What the file's tests took in one run.
 * @returns {number}
 */
export function runsFor(seconds) {
  // A report that gives no time is no reason for fewer runs.
  return RUNS_BY_SECONDS.find(({ upTo }) => seconds <= upTo)?.runs ?? 10;
}

/**
 * Reads what a finished Vitest run took on each file it ran at least one test of.
 *
 * @param {string} report The JSON reporter's file.
 * @returns {Map<string, number>} Seconds by absolute path; empty when the report is missing or is
 *   not one.
 */
function secondsByFile(report) {
  /** @type {{ testResults?: { name?: unknown, startTime?: unknown, endTime?: unknown,
   *   assertionResults?: { status?: unknown }[] }[] }} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(report, "utf8"));
  } catch {
    return new Map();
  }
  return new Map(
    (parsed.testResults ?? [])
      .filter(({ assertionResults }) => assertionResults?.some(({ status }) => status === "passed"))
      .map(({ name, startTime, endTime }) => [
        String(name),
        (Number(endTime) - Number(startTime)) / 1000,
      ])
  );
}

/**
 * Runs files once under a config, or with repeats, in one Vitest process.
 *
 * @param {string} root
 * @param {string} config Repository-relative.
 * @param {readonly string[]} files Repository-relative.
 * @param {{ repeats: number, called: string }} how How many times each test runs again after its first
 *   run in the process, and what those runs are called in a failure.
 * @returns {{ failure: string } | { seconds: Map<string, number> }} Why the process did not pass, or
 *   what each file took, by its repository-relative path.
 */
function runVitest(root, config, files, { repeats, called }) {
  const scratch = mkdtempSync(path.join(tmpdir(), "battery-repeat-"));
  const report = path.join(scratch, "report.json");
  try {
    // An absolute path is no flag whatever its name starts with, and matches no other file of the
    // tree but one whose name continues it.
    const absolute = files.map((file) => path.join(root, file));
    const { status, signal, error } = spawnSync(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        "--config",
        path.basename(config),
        ...(repeats > 0 ? [`--repeats=${String(repeats)}`] : []),
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${report}`,
        ...absolute,
      ],
      { cwd: path.join(root, path.dirname(config)), stdio: ["ignore", "inherit", "inherit"] }
    );
    if (error !== undefined) return { failure: `Vitest could not start: ${error.message}` };
    if (signal !== null) return { failure: `Vitest was stopped by ${signal}` };
    if (status !== 0) return { failure: `a test failed in ${called} (exit ${String(status)})` };
    const ran = secondsByFile(report);
    const idle = files.filter((file) => !ran.has(path.join(root, file)));
    if (idle.length > 0) {
      return { failure: `no test of ${idle.map((file) => JSON.stringify(file)).join(", ")} ran` };
    }
    return { seconds: new Map(files.map((file) => [file, ran.get(path.join(root, file)) ?? 0])) };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * Runs one config's files: once, to measure them, then again as many times as each one's row gives.
 *
 * @param {string} root
 * @param {string} config Repository-relative.
 * @param {readonly string[]} files Repository-relative.
 * @returns {string | null} Why the runs are not a pass; null when they are one.
 */
function repeatUnder(root, config, files) {
  const first = runVitest(root, config, files, { repeats: 0, called: "the first run" });
  if ("failure" in first) return first.failure;
  /** @type {Map<number, string[]>} */
  const byRuns = new Map();
  for (const [file, seconds] of first.seconds) {
    const runs = runsFor(seconds);
    byRuns.set(runs, [...(byRuns.get(runs) ?? []), file]);
    print(
      `${config}: ${JSON.stringify(file)} took ${seconds.toFixed(1)} s in one run: ${String(runs)} runs`
    );
  }
  /** @type {string[]} */
  const failures = [];
  for (const [runs, own] of byRuns) {
    // The first run is one of them, and the process below runs each test once before it repeats it.
    const called = `one of runs 2 to ${String(runs)}`;
    const again = runVitest(root, config, own, { repeats: runs - 2, called });
    if ("failure" in again) failures.push(again.failure);
  }
  return failures.length === 0 ? null : failures.join("; ");
}

/**
 * Sorts the changed test files by who runs them.
 *
 * @param {readonly string[]} files
 * @param {ReadonlyMap<string, readonly string[]>} labels Each collected file's sources.
 * @returns {{ byConfig: Map<string, string[]>, others: string[], lost: string[] }} The files of
 *   each Vitest config, a line per file another runner owns, and the files no collector runs.
 */
function sortByRunner(files, labels) {
  /** @type {Map<string, string[]>} */
  const byConfig = new Map();
  /** @type {string[]} */
  const others = [];
  /** @type {string[]} */
  const lost = [];
  for (const file of files) {
    const sources = labels.get(file) ?? [];
    if (sources.length === 0) lost.push(file);
    for (const source of sources) {
      if (!source.startsWith(VITEST)) {
        others.push(`not repeated, ${source} runs it: ${JSON.stringify(file)}`);
        continue;
      }
      // A config with projects is one source per project, `<config>#<project>`, and one run.
      const config = source.slice(VITEST.length).replace(/#.*$/, "");
      byConfig.set(config, [...new Set([...(byConfig.get(config) ?? []), file])]);
    }
  }
  return { byConfig, others, lost };
}

/** @returns {number} Process exit code. */
function main() {
  /** @type {string} */
  let root;
  /** @type {string} */
  let base;
  /** @type {string[]} */
  let files;
  try {
    root = repositoryRoot(process.cwd());
    base = baseCommit(root);
    files = changedPaths(root, base)
      .filter(({ path: file, present }) => present && CANONICAL_TEST_SHAPED.test(file))
      .map(({ path: file }) => file);
  } catch (error) {
    print(`RED: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const report = files.length === 0 ? null : reachReport(root);
  const labels = report === null || typeof report === "string" ? report : reachLabels(report);
  if (typeof labels === "string") {
    print(`RED: ${labels}`);
    return 1;
  }
  const { byConfig, others, lost } = sortByRunner(files, labels ?? new Map());
  const count = new Set([...byConfig.values()].flat()).size;
  print(`${String(count)} Vitest test file(s) added or modified against ${base}`);
  for (const line of others) print(line);
  /** @type {string[]} */
  const failures = lost.map(
    (file) => `no collector runs ${JSON.stringify(file)}, so it was not repeated`
  );
  for (const [config, own] of byConfig) {
    const failure = repeatUnder(root, config, own);
    if (failure !== null) failures.push(`${config}: ${failure}`);
  }
  for (const failure of failures) print(`RED: ${failure}`);
  if (failures.length > 0) return 1;
  print(
    count === 0
      ? "GREEN: nothing to repeat"
      : `GREEN: every test of ${String(count)} file(s) passed in every run`
  );
  return 0;
}

if (isEntryPoint(import.meta.url)) process.exitCode = main();
