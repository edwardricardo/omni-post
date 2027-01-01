// @ts-check
/**
 * @file fitness-steps.mjs
 * @description Runs every numbered step of `.github/workflows/fitness.yml` on the checkout it is
 *   started in, as the battery's step `fitness`, so a violation CI would find on the pull request is
 *   found before the push. The steps, their text and their variables are the workflow's own, read by
 *   `lib/fitness-steps-core.mjs`; nothing here names a check.
 *
 *   Each step's text runs as GitHub's runner runs a step with no `shell` key: written to a file and
 *   handed to `bash -e` in the repository's root
 *   (https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell).
 *   It gets the caller's environment with `CI=true` and the runner's files under a scratch directory
 *   of the run, without the variables that would point git at another repository. Every step runs,
 *   whatever the ones before it did, and the last line of the run names every step that did not pass.
 *
 *   The log is a list of sections, one per step: a line `fitness-steps: start #<n> <name>`, the step's
 *   output with `| ` before each of its lines, and a line `fitness-steps: end #<n>` with its verdict,
 *   its seconds and its exit code. A step writes into a pipe this command reads, never into the log,
 *   so no line it prints can pass for one of the marks: the battery's verdict reads one section by
 *   them (`battery-verdict.mjs`).
 *
 *   The run is RED when any step exits non-zero, when a step cannot run here, which is named with the
 *   reason, or when a step leaves a value for a later step (`GITHUB_ENV`, `GITHUB_OUTPUT`,
 *   `GITHUB_PATH`), since this command carries none over.
 *
 *   The base the comparing steps get is the commit `--base` names, which is how the battery hands over
 *   the one it computed, else the merge base of `HEAD` and `origin/main`; with neither the run is RED.
 *   The caller's own `FITNESS_BASE_REF` is not read, and no step sees it.
 *
 *   Usage: `node scripts/testing/fitness-steps.mjs [--base <commit>]`. Exit codes: 0 every numbered
 *   step passed; 1 any did not, or the workflow or the base could not be read; 2 a usage error.
 * @layer infrastructure
 */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { baseCommit, namedBase, repositoryRoot } from "./lib/battery-change.mjs";
import { readFitnessSteps } from "./lib/fitness-steps-core.mjs";
import { gitEnvironment } from "./lib/git-environment.mjs";
import { isEntryPoint } from "./lib/script-entry.mjs";
import { escapeControls } from "./lib/terminal-text.mjs";

/** @typedef {import("./lib/fitness-steps-core.mjs").FitnessStep} FitnessStep */

const WORKFLOW = ".github/workflows/fitness.yml";
const USAGE = "usage: node scripts/testing/fitness-steps.mjs [--base <commit>]";
/** The runner's files a step uses to hand a value to a later one. */
const HANDOVER_FILES = ["GITHUB_ENV", "GITHUB_OUTPUT", "GITHUB_PATH"];

/** @param {string} line */
function print(line) {
  process.stdout.write(`${escapeControls(line)}\n`);
}

/**
 * Runs one step's text.
 *
 * @param {FitnessStep} step
 * @param {{ root: string, scratch: string }} where
 * @returns {Promise<{ passed: boolean, what: string }>} Whether it passed, and its exit code or why it has none.
 */
async function runStep(step, { root, scratch }) {
  /** @param {string} what */
  const failed = (what) => ({ passed: false, what });
  if (step.problem !== null) return failed(`cannot run here: ${step.problem}`);
  const script = path.join(scratch, "step.sh");
  writeFileSync(script, `${step.run}\n`);
  const files = Object.fromEntries(
    [...HANDOVER_FILES, "GITHUB_STEP_SUMMARY"].map((name) => [name, path.join(scratch, name)])
  );
  for (const file of Object.values(files)) writeFileSync(file, "");
  // The variable that names this run's base would reach a step that declares none, which CI never does.
  const { FITNESS_BASE_REF: _base, ...inherited } = gitEnvironment();
  // The outer shell only joins the step's two streams, so the log keeps the order they were written in.
  const child = spawn("bash", ["-c", 'exec bash -e "$1" 2>&1', "bash", script], {
    cwd: root,
    env: { ...inherited, CI: "true", RUNNER_TEMP: scratch, ...files, ...step.env },
    stdio: ["ignore", "pipe", "inherit"],
  });
  const ended = once(child, "close");
  // A shell that cannot start fails this promise while the loop below still reads; it is awaited there.
  ended.catch(() => {});
  try {
    for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      process.stdout.write(`| ${line}\n`);
    }
    const [status, signal] = await ended;
    if (signal !== null) return failed(`stopped by ${String(signal)}`);
    if (status !== 0) return failed(`exit ${String(status)}`);
  } catch (error) {
    return failed(`could not start: ${error instanceof Error ? error.message : String(error)}`);
  }
  const handed = HANDOVER_FILES.filter((name) => readFileSync(files[name] ?? "", "utf8") !== "");
  return handed.length === 0
    ? { passed: true, what: "exit 0" }
    : failed(`exit 0, but it left a value in ${handed.join(", ")}, which no later step gets here`);
}

/**
 * @param {readonly string[]} argv
 * @returns {Promise<number>} Process exit code.
 */
async function main(argv) {
  const named = namedBase(argv);
  if (named === null) {
    process.stderr.write(`fitness-steps: unknown argument\n${USAGE}\n`);
    return 2;
  }
  /** @type {string} */
  let root;
  /** @type {FitnessStep[]} */
  let steps;
  try {
    root = repositoryRoot(process.cwd());
    const base = baseCommit(root, named);
    steps = readFitnessSteps(readFileSync(path.join(root, WORKFLOW), "utf8"), base);
  } catch (error) {
    print(`fitness-steps: RED: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
  const scratch = mkdtempSync(path.join(tmpdir(), "fitness-steps-"));
  /** @type {string[]} */
  const failed = [];
  try {
    for (const step of steps) {
      print(`fitness-steps: start ${step.name}`);
      const started = Date.now();
      const { passed, what } = await runStep(step, { root, scratch });
      const seconds = String(Math.round((Date.now() - started) / 1000));
      print(
        `fitness-steps: end ${step.number} ${passed ? "passed" : "FAILED"}, ${seconds}s: ${what}`
      );
      if (!passed) failed.push(`${step.number} (${what})`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  const count = String(steps.length);
  if (failed.length === 0) {
    print(`fitness-steps: GREEN: all ${count} numbered steps passed`);
    return 0;
  }
  print(
    `fitness-steps: RED: ${String(failed.length)} of ${count} numbered steps did not pass: ` +
      failed.join(", ")
  );
  return 1;
}

if (isEntryPoint(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
