// @ts-check
/**
 * @file fitness-steps-core.mjs
 * @description Reads the numbered steps of `.github/workflows/fitness.yml` and says how each one
 *   runs outside GitHub Actions. A numbered step is one whose name opens with `#<n> `, the number
 *   fitness #44 holds to the inventory. It writes no command of its own: the text a step runs is the
 *   workflow's, so what the battery runs and what CI runs cannot differ.
 *
 *   A step runs here exactly when every key of its own, of its job and of the workflow is one this
 *   module knows the meaning of. Any other (a shell of its own, a working directory, an action, a
 *   container, a matrix, an expression it does not know) makes the step one that cannot run, with
 *   the reason, and the command that runs the steps turns RED on it: a step nobody ran must not
 *   read as one that passed.
 *
 *   The run stands for a pull request against the main branch, the event under which every numbered
 *   step runs: the two conditions the workflow uses hold, and the pull request's base commit is the
 *   one the caller passes. A variable the workflow fills from the job's token or from the repository's
 *   name is left as the caller's environment has it, because `gh` then uses the machine's own login
 *   and the checkout's own remote.
 *
 *   The workflow is read by `workflow-yaml.mts`, whose header states what it understands and what it
 *   refuses by throwing.
 * @layer infrastructure
 */
import { collectionOf, isFolded, readMapping, readSequence, scalarOf } from "./workflow-yaml.mts";

/** @typedef {import("./workflow-yaml.mts").Mapping} Mapping */

/**
 * @typedef {object} FitnessStep
 * @property {string} number The step's number, as `#<n>`.
 * @property {string} name Its whole name.
 * @property {string} run The text it runs.
 * @property {Readonly<Record<string, string>>} env The variables it sets, resolved.
 * @property {string | null} problem Why it cannot run here; null when it can.
 */

const NUMBERED = /^(#\d+)\s/;
/** A numbered step's name line, read from the text: the count the parsed steps are held to. */
const NUMBERED_LINE = /^\s*(?:-\s+)?name:\s*["']?#\d+\s/;
const EXPRESSION = /^\$\{\{\s*(.*?)\s*\}\}$/;

/** The keys that leave how a numbered step runs as this module runs it. */
const WORKFLOW_KEYS = new Set(["name", "on", "permissions", "concurrency", "jobs"]);
const JOB_KEYS = new Set(["name", "runs-on", "timeout-minutes", "permissions", "env", "steps"]);
const STEP_KEYS = new Set(["name", "id", "if", "env", "run"]);

/** The conditions under which a step runs on a pull request whatever the steps before it did. */
export const CONDITIONS = Object.freeze([
  "always()",
  "${{ always() }}",
  "${{ always() && github.event_name == 'pull_request' }}",
]);

/** The expressions whose value is the pull request's base commit. */
const BASE_EXPRESSIONS = new Set([
  "github.event.pull_request.base.sha",
  "github.event.pull_request.base.sha || 'HEAD~1'",
]);
/** The expressions `gh` has its own answer for outside a job. */
const LEFT_TO_THE_MACHINE = new Set(["secrets.GITHUB_TOKEN", "github.repository"]);

/**
 * @param {Mapping} mapping
 * @param {ReadonlySet<string>} known
 * @returns {string[]} The keys of the mapping that are not known ones.
 */
function unknownKeys(mapping, known) {
  return [...mapping.keys()].filter((key) => !known.has(key));
}

/**
 * Resolves the `env` of a job or a step.
 *
 * @param {Mapping} owner
 * @param {string} base The pull request's base commit.
 * @returns {{ env: Record<string, string>, problems: string[] }}
 */
function readEnv(owner, base) {
  /** @type {Record<string, string>} */
  const env = {};
  /** @type {string[]} */
  const problems = [];
  if (!owner.has("env")) return { env, problems };
  const declared = readMapping(collectionOf(owner, "env"), "env");
  for (const key of declared.keys()) {
    const value = scalarOf(declared, key) ?? "";
    const expression = EXPRESSION.exec(value)?.[1];
    if (expression !== undefined && BASE_EXPRESSIONS.has(expression)) env[key] = base;
    else if (!value.includes("${{")) env[key] = value;
    else if (expression === undefined || !LEFT_TO_THE_MACHINE.has(expression)) {
      problems.push(`its variable ${key} holds an expression with no local value: ${value}`);
    }
  }
  return { env, problems };
}

/**
 * Reads one step of a job.
 *
 * @param {Mapping} step
 * @param {string} name
 * @param {{ env: Record<string, string>, problems: readonly string[] }} job What its job gives it.
 * @param {string} base The pull request's base commit.
 * @returns {FitnessStep}
 */
function readStep(step, name, job, base) {
  const problems = [...job.problems];
  const foreign = unknownKeys(step, STEP_KEYS);
  if (foreign.length > 0) problems.push(`it declares ${foreign.join(", ")}`);
  const condition = scalarOf(step, "if");
  if (condition !== undefined && !CONDITIONS.includes(condition)) {
    problems.push(`its condition has no local value: ${condition}`);
  }
  const run = scalarOf(step, "run") ?? "";
  if (run === "") problems.push("it has no run text");
  if (isFolded(step, "run"))
    problems.push("its run text is a folded scalar, which YAML would join");
  if (run.includes("${{")) problems.push("its run text holds an expression");
  const own = readEnv(step, base);
  problems.push(...own.problems);
  return {
    number: NUMBERED.exec(name)?.[1] ?? "",
    name,
    run,
    env: { ...job.env, ...own.env },
    problem: problems.length === 0 ? null : problems.join("; "),
  };
}

/**
 * @function readFitnessSteps
 * @description Reads every numbered step of the workflow, in the order the file gives them.
 * @param {string} text The text of `fitness.yml`.
 * @param {string} base The commit that stands for the pull request's base.
 * @returns {FitnessStep[]} The steps, each with its reason when it cannot run here.
 * @throws {Error} When the workflow is not one the reader understands, holds no numbered step, or
 *   holds a line that names one the reader did not give back.
 */
export function readFitnessSteps(text, base) {
  const lines = text.split("\n");
  const workflow = readMapping(lines, "fitness.yml");
  const workflowProblems = unknownKeys(workflow, WORKFLOW_KEYS).map(
    (key) => `the workflow declares ${key}`
  );
  /** @type {FitnessStep[]} */
  const steps = [];
  for (const [jobId, entry] of readMapping(collectionOf(workflow, "jobs"), "fitness.yml > jobs")) {
    const job = readMapping(entry.body, entry.where);
    if (!job.has("steps")) continue;
    const { env, problems } = readEnv(job, base);
    const foreign = unknownKeys(job, JOB_KEYS).map((key) => `its job ${jobId} declares ${key}`);
    const given = { env, problems: [...workflowProblems, ...foreign, ...problems] };
    for (const stepLines of readSequence(collectionOf(job, "steps"), `${entry.where} > steps`)) {
      const step = readMapping(stepLines, `${entry.where} > step`);
      const name = scalarOf(step, "name") ?? "";
      if (NUMBERED.test(name)) steps.push(readStep(step, name, given, base));
    }
  }
  const named = lines.filter((line) => NUMBERED_LINE.test(line)).length;
  if (steps.length === 0) throw new Error("fitness.yml holds no numbered step");
  if (steps.length !== named) {
    throw new Error(
      `fitness.yml names ${String(named)} numbered steps and ${String(steps.length)} were read`
    );
  }
  return steps;
}
