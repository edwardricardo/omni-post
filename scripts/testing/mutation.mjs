// @ts-check
/**
 * @file mutation.mjs
 * @description The mutation command: does a test fail when the code it covers changes? It runs
 *   StrykerJS over one workspace package with the root `stryker.config.mjs`, reads the JSON report
 *   and prints how many mutants hold each status and the tests that cover a mutant and kill none.
 *   With `--confirm` it runs the survivors a second time against the package's whole suite and
 *   counts only the ones that survive that run too. The arguments, the options and the reading are
 *   `lib/mutation-run.mjs`'s.
 *
 *   THE ENVIRONMENT. The API's env module refuses to load without its secrets, so every run gets
 *   the platform's variables from `scripts/start/lib/start-environment.mjs`, random and held in
 *   memory. Of the caller's shell it gets only the path and the temporary directory, and its home is
 *   a directory of its own, so no mutant reads a database, a key or a credentials file from either.
 *   No environment file is read or written, and the sandbox receives none.
 *
 *   WHAT IT WRITES in the tree, all of it ignored by git: Stryker's sandbox, `.stryker-tmp/`,
 *   which goes with the run unless a signal ends it, with vitest's caches in it; the home of the
 *   run, `reports/mutation/home/`; and the reports, under `reports/mutation/` unless `--out` names a
 *   file outside the tree. It replaces the reports of that directory and no other file: outside the
 *   tree it takes a name nothing holds.
 *
 *   EXIT CODES. 0 Stryker ran, whatever survived; 1 Stryker failed, whatever its own code, which the
 *   message names; 2 usage: an unknown flag, a directory that is no workspace package with a vitest
 *   config, a glob that matches no file to mutate, an `--out` inside the tree and outside
 *   `reports/mutation/` or on a file that exists; 3 the tree could not be read, an exclusion matches
 *   no file, an earlier report could not be removed, or Stryker could not start, was ended by a
 *   signal, left no report, made no mutant or ran none, since a run that measured nothing is no result.
 *
 *   Usage: `node scripts/testing/mutation.mjs --package <dir> [--mutate <globs>] [--static]
 *   [--confirm] [--concurrency <n>] [--out <file>]`, or `pnpm mutation`. `--mutate` takes globs
 *   relative to the repository root, separated by commas and so with no brace list, in place of the
 *   package's `src`. `--static` adds the mutants of code that runs outside every test, on load or in
 *   a hook that runs once: each of them runs every test of the package.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { generateEnvironment } from "../start/lib/start-environment.mjs";
import { workspaceManifests } from "./lib/dependency-manifests.mjs";
import {
  EXCLUDED_TESTS,
  confirmSurvivors,
  excludedTestsOf,
  globsWithoutSource,
  packageRefusal,
  parseMutationArgs,
  readReport,
  reportFiles,
  sourceGlobs,
  staleExclusions,
  strykerEnvironment,
  survivorRanges,
} from "./lib/mutation-run.mjs";
import {
  EXIT,
  byCodeUnit,
  cliResult,
  isEntryPoint,
  listTrackedFiles,
  messageOf,
  readText,
} from "./lib/record-helpers.mjs";
import { escapeControls } from "./lib/terminal-text.mjs";
import { WORKSPACE_FILE } from "./workspace-block-reader.mjs";

/** This repository's root. */
const ROOT = path.resolve(fileURLToPath(new URL("../../", import.meta.url)));

/** Stryker's command, run with this process's own node. */
const STRYKER = "node_modules/@stryker-mutator/core/bin/stryker.js";

const USAGE =
  "usage: node scripts/testing/mutation.mjs --package <dir> [--mutate <globs>] [--static] [--confirm] [--concurrency <n>] [--out <file>]";

/**
 * @template T
 * @typedef {import("./lib/record-helpers.mjs").Result<T>} Result
 */

/**
 * @typedef {import("./lib/record-helpers.mjs").CliResult} CliResult
 * @typedef {import("./lib/mutation-run.mjs").MutationRun} MutationRun
 * @typedef {import("./lib/mutation-run.mjs").Reading} Reading
 * @typedef {import("./lib/mutation-run.mjs").Confirmation} Confirmation
 * @typedef {import("./lib/mutation-run.mjs").Exclusion} Exclusion
 */

/**
 * @typedef {object} Ended How a process ended, as `spawnSync` tells it.
 * @property {number | null} status
 * @property {string | null} signal
 * @property {Error} [error] Why it could not start.
 */

/**
 * @typedef {object} Seams What the suite replaces.
 * @property {(command: string, args: readonly string[], options: { cwd: string, env: Record<string, string>, stdio: "inherit" }) => Ended} spawn
 *   Starts Stryker's process and waits for its end.
 * @property {Readonly<Record<string, string | undefined>>} env The caller's environment.
 * @property {readonly Exclusion[]} exclusions The tests no run includes.
 */

/**
 * @description Says why the tree gives no run of a package.
 * @param {{ packageDir: string, mutate: readonly string[] | null }} asked
 * @param {readonly Exclusion[]} exclusions
 * @returns {CliResult | null} The refusal, or `null` when the package can be mutated.
 */
function refusalOf({ packageDir, mutate }, exclusions) {
  const tracked = listTrackedFiles(ROOT);
  if ("error" in tracked) return cliResult(EXIT.UNREAD, [`mutation: unread: ${tracked.error}`]);
  const workspace = readText(ROOT, WORKSPACE_FILE);
  if ("error" in workspace) return cliResult(EXIT.UNREAD, [`mutation: unread: ${workspace.error}`]);
  const manifests = workspaceManifests(workspace.value, tracked.value);
  if ("error" in manifests) return cliResult(EXIT.UNREAD, [`mutation: unread: ${manifests.error}`]);
  const refusal = packageRefusal(packageDir, manifests.value, tracked.value);
  if (refusal !== null) {
    return cliResult(EXIT.USAGE, [`mutation: refused: ${escapeControls(refusal)}`, USAGE]);
  }
  const empty = globsWithoutSource(sourceGlobs({ packageDir, mutate }), (glob) =>
    globSync(glob, { cwd: ROOT }).filter((file) =>
      statSync(path.resolve(ROOT, file), { throwIfNoEntry: false })?.isFile()
    )
  );
  if (empty.length > 0) {
    const lines = empty.map(
      (glob) => `mutation: refused: ${escapeControls(glob)} matches no file to mutate`
    );
    return cliResult(EXIT.USAGE, [...lines, USAGE]);
  }
  const stale = staleExclusions(exclusions, tracked.value);
  if (stale.length === 0) return null;
  return cliResult(
    EXIT.UNREAD,
    stale.map(
      (glob) =>
        `mutation: ${glob} matches no file: delete its entry from EXCLUDED_TESTS in scripts/testing/lib/mutation-run.mjs`
    )
  );
}

/**
 * @description Removes the reports an earlier run left, so that none is read as this run's. Outside
 *   the report directory a file may be anyone's, so one that exists is refused instead.
 * @param {{ first: string, confirm: string, ours: boolean }} reports
 * @returns {CliResult | null} Why the run cannot write its reports, or `null`.
 */
function clearReports({ first, confirm, ours }) {
  const files = [first, confirm];
  const taken = ours ? undefined : files.find((file) => existsSync(file));
  if (taken !== undefined) {
    return cliResult(EXIT.USAGE, [
      `mutation: --out: ${escapeControls(taken)} exists: name another file`,
      USAGE,
    ]);
  }
  try {
    for (const file of files) rmSync(file, { force: true });
    return null;
  } catch (error) {
    return cliResult(EXIT.UNREAD, [`mutation: an earlier report stays: ${messageOf(error)}`]);
  }
}

/**
 * @description Runs Stryker once, its output on this process's own streams, and reads its report.
 * @param {MutationRun} run
 * @param {Seams} seams
 * @returns {{ reading: Reading } | { failed: CliResult }} The report, or how the command ends.
 */
function measure(run, { spawn, env }) {
  const platform = new Map(generateEnvironment({ randomBytes }));
  const environment = strykerEnvironment(ROOT, env, platform, run);
  try {
    mkdirSync(environment.HOME, { recursive: true });
  } catch (error) {
    return {
      failed: cliResult(EXIT.UNREAD, [`mutation: no home for the run: ${messageOf(error)}`]),
    };
  }
  const { status, signal, error } = spawn(
    process.execPath,
    [STRYKER, "run", "stryker.config.mjs"],
    { cwd: ROOT, env: environment, stdio: "inherit" }
  );
  if (error !== undefined) {
    return {
      failed: cliResult(EXIT.UNREAD, [`mutation: Stryker could not start: ${messageOf(error)}`]),
    };
  }
  if (status === null) {
    return { failed: cliResult(EXIT.UNREAD, [`mutation: ${signal} ended Stryker`]) };
  }
  if (status !== 0) {
    return { failed: cliResult(EXIT.VERDICT, [`mutation: Stryker failed: exit ${status}`]) };
  }
  /** @type {string} */
  let text;
  try {
    text = readFileSync(run.report, "utf8");
  } catch (error) {
    return {
      failed: cliResult(EXIT.UNREAD, [`mutation: Stryker left no report: ${messageOf(error)}`]),
    };
  }
  const reading = readReport(text);
  if ("error" in reading) {
    return { failed: cliResult(EXIT.UNREAD, [`mutation: ${run.report}: ${reading.error}`]) };
  }
  return { reading: reading.value };
}

/**
 * @description Words what the first run found.
 * @param {MutationRun} run
 * @param {Reading} reading
 * @returns {string[]} The totals, then each test that covers a mutant and kills none.
 */
function firstRunLines(run, { mutants, totals, idleTests }) {
  const counts = Object.entries(totals)
    .sort(([left], [right]) => byCodeUnit(left, right))
    .map(([status, count]) => `${count} ${status}`);
  return [
    `mutation: ${run.packageDir}: ${mutants.length} mutants: ${counts.join(", ")}`,
    `mutation: ${idleTests.length} tests cover a mutant and kill none`,
    ...idleTests.map((test) => `  idle: ${escapeControls(test)}`),
    `mutation: report ${run.report}`,
  ];
}

/**
 * @description Words what the run with the analysis off made of the survivors.
 * @param {Confirmation} confirmation
 * @returns {string[]} How many are confirmed, then each survivor under what became of it.
 */
function confirmationLines(confirmation) {
  const { confirmed, refuted, unmeasured } = confirmation;
  const survivors = confirmed.length + refuted.length + unmeasured.length;
  return [
    `mutation: ${confirmed.length} of ${survivors} survivors confirmed by the package's whole suite`,
    ...Object.entries(confirmation).flatMap(([label, mutants]) =>
      mutants.map((/** @type {{ key: string }} */ { key }) => `  ${label}: ${escapeControls(key)}`)
    ),
  ];
}

/**
 * @description Runs the command.
 * @param {readonly string[]} argv The arguments, without node and the script.
 * @param {Seams} [seams]
 * @returns {CliResult} What it prints after Stryker's own output, and its exit code.
 */
export function main(
  argv,
  seams = { spawn: spawnSync, env: process.env, exclusions: EXCLUDED_TESTS }
) {
  const parsed = parseMutationArgs(argv);
  if ("error" in parsed) return cliResult(EXIT.USAGE, [`mutation: ${parsed.error}`, USAGE]);
  const { packageDir, mutate, statics, confirm, concurrency, out } = parsed.value;
  const reports = reportFiles(ROOT, packageDir, out);
  if ("error" in reports) return cliResult(EXIT.USAGE, [`mutation: ${reports.error}`, USAGE]);
  const refusal =
    refusalOf({ packageDir, mutate }, seams.exclusions) ?? clearReports(reports.value);
  if (refusal !== null) return refusal;

  /** @type {MutationRun} */
  const run = {
    packageDir,
    mutate,
    analysis: "perTest",
    statics,
    concurrency,
    excludedTests: excludedTestsOf(seams.exclusions, packageDir),
    report: reports.value.first,
  };
  const first = measure(run, seams);
  if ("failed" in first) return first.failed;
  const { mutants, totals } = first.reading;
  if (mutants.length === 0) {
    return cliResult(EXIT.UNREAD, [
      `mutation: ${packageDir}: no mutant: Stryker found nothing to change, so nothing was measured`,
    ]);
  }
  if (totals["Ignored"] === mutants.length) {
    return cliResult(EXIT.UNREAD, [
      `mutation: ${packageDir}: ${mutants.length} Ignored and no other: nothing was measured${statics ? "" : "; --static adds the ones of code no test runs by itself"}`,
    ]);
  }
  const lines = firstRunLines(run, first.reading);
  if (!confirm || first.reading.totals["Survived"] === undefined) {
    return cliResult(EXIT.CLEAN, lines);
  }

  const second = measure(
    {
      ...run,
      mutate: survivorRanges(first.reading),
      analysis: "off",
      report: reports.value.confirm,
    },
    seams
  );
  if ("failed" in second) {
    const { code, output } = second.failed;
    return { code, output: cliResult(code, lines).output + output };
  }
  // A run that chose its tests by coverage is the first one again, whatever it was asked for.
  if (second.reading.coverage) {
    return cliResult(EXIT.UNREAD, [
      ...lines,
      "mutation: the second run chose its tests by coverage: it confirms no survivor",
    ]);
  }
  const confirmation = confirmSurvivors(first.reading, second.reading);
  return cliResult(EXIT.CLEAN, [...lines, ...confirmationLines(confirmation)]);
}

if (isEntryPoint(import.meta.url)) {
  const { code, output } = main(process.argv.slice(2));
  (code === EXIT.CLEAN ? process.stdout : process.stderr).write(output);
  process.exitCode = code;
}
