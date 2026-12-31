/**
 * @file job-command.ts
 * @description Reads the step of a CI job that runs a collector, for rule R2. That a step holds the
 *              registered entrypoint says little: a shorter matrix, a `|| true`, a file filter or a
 *              condition leaves the text there and the suite unrun, or its failure unseen. So the
 *              step's command is read whole and held to what this module knows: the entrypoint
 *              first, then arguments of a closed list, in a step and a job that run and can fail.
 *              Anything else is a violation that quotes it, never a guess at its effect.
 *
 *              Its limits: the environment a step sets is not read, so a runner narrowed through a
 *              variable passes; and a required job that another job's failure skips is seen by no
 *              rule here.
 * @layer infrastructure
 */
import { asRecord } from "./registry.js";

/** The conditions under which a job or a step runs whatever came before it. */
const KNOWN_CONDITIONS: ReadonlySet<string> = new Set(["always()", "!cancelled()"]);

/** The keys a step may hold: any other changes how, or whether, its command decides the job. */
const KNOWN_STEP_KEYS: ReadonlySet<string> = new Set([
  "name",
  "id",
  "if",
  "env",
  "run",
  "timeout-minutes",
]);

/** The arguments that take no test out of a run: go on after a failure, and measure coverage. */
const KNOWN_ARGUMENTS: ReadonlySet<string> = new Set(["--continue", "--coverage.enabled"]);

/** `--shard=<a matrix value>/<total>`, the expression's spaces taken out by {@link wordsOf}. */
const SHARD_ARGUMENT = /^--shard=\$\{\{matrix\.([\w-]+)\}\}\/(\d+)$/;

/** turbo's exclusion of one workspace package, by a name that is its directory after the `@`. */
const EXCLUDED_PACKAGE = /^--filter=!@(.+)$/;

/** The config a command names, and the one Vitest finds by itself when it names none. */
const DEFAULT_CONFIG = /^vitest\.config\.[cm]?[jt]s$/;

/** One step whose command holds the entrypoint, with its job. */
export interface JobStep {
  readonly job: Record<string, unknown>;
  readonly step: Record<string, unknown>;
  readonly run: string;
}

/** What the registry says about the command. */
export interface ExpectedCommand {
  readonly entrypoint: string;
  /** The directories the entry declares its job leaves out. */
  readonly exclude: readonly string[];
}

/**
 * @param text - A command.
 * @returns Its words, a line broken with a backslash joined and an expression written with no space.
 */
function wordsOf(text: string): string[] {
  return text
    .replace(/\\\n/g, " ")
    .replace(/\$\{\{(.*?)\}\}/g, (_whole, inner: string) => `\${{${inner.replace(/\s+/g, "")}}}`)
    .trim()
    .split(/[ \t]+/);
}

/**
 * @param holder - A job or a step.
 * @param called - What to call it in a message.
 * @returns Why its condition is not one this module knows, or nothing.
 */
function conditionProblems(holder: Record<string, unknown>, called: string): string[] {
  if (holder.if === undefined) return [];
  const written = String(holder.if);
  const condition = /^\$\{\{\s*(.*?)\s*\}\}$/.exec(written)?.[1] ?? written.trim();
  if (KNOWN_CONDITIONS.has(condition)) return [];
  return [`its ${called} runs under a condition this check does not know: ${condition}`];
}

/**
 * @param job - A job.
 * @param key - The matrix key its command takes the shard from.
 * @param total - How many parts the command splits the suite in.
 * @returns Why the matrix does not run each part once, or nothing.
 */
function shardProblems(job: Record<string, unknown>, key: string, total: number): string[] {
  const listed = asRecord(asRecord(job.strategy)?.matrix)?.[key];
  const values = Array.isArray(listed) ? listed.map(String) : [];
  const whole = Array.from({ length: total }, (_part, index) => String(index + 1));
  const complete =
    values.length === whole.length && whole.every((part) => values.includes(part)) && total > 0;
  if (complete) return [];
  return [
    `its matrix runs shards ${values.join(", ")} and its command splits the suite in ${String(total)}`,
  ];
}

/**
 * @description Holds one step that carries an entrypoint to a command this module can read whole.
 * @param found - The step, its job and its run text.
 * @param expected - The entrypoint and the directories the entry leaves out.
 * @returns Why the step may not run the whole collector, or may hide its failure; empty when it runs
 *   it and its failure is the job's.
 */
export function checkJobCommand(found: JobStep, expected: ExpectedCommand): string[] {
  const { job, step, run } = found;
  const messages = [...conditionProblems(job, "job"), ...conditionProblems(step, "step")];
  if (job["continue-on-error"] !== undefined) messages.push("its job declares continue-on-error");
  for (const key of Object.keys(step).filter((name) => !KNOWN_STEP_KEYS.has(name))) {
    messages.push(`its step declares ${key}`);
  }
  if (run.replace(/\\\n/g, " ").trim().includes("\n")) {
    return [...messages, "its run text holds more than one command"];
  }
  const words = wordsOf(run);
  const start = wordsOf(expected.entrypoint);
  // An entrypoint may stop inside a word, as `--shard=` does: that word is then an argument to read.
  const open = start.at(-1)?.endsWith("=") === true ? start.pop() : undefined;
  const begins = start.every((word, index) => words[index] === word);
  if (!begins || (open !== undefined && words[start.length]?.startsWith(open) !== true)) {
    return [...messages, `its command does not start with "${expected.entrypoint}"`];
  }
  for (const word of words.slice(start.length)) {
    const shard = SHARD_ARGUMENT.exec(word);
    const left = EXCLUDED_PACKAGE.exec(word)?.[1];
    if (shard !== null) messages.push(...shardProblems(job, shard[1] ?? "", Number(shard[2])));
    else if (KNOWN_ARGUMENTS.has(word)) continue;
    else if (left === undefined || !expected.exclude.includes(left)) {
      messages.push(`its command has an argument this check does not know: "${word}"`);
    }
  }
  return messages;
}

/**
 * @description Names the sources a Vitest command does not run, by the config it names: `vitest run`
 *   reads the package's `vitest.config.*` unless `--config` names another file.
 * @param entrypoint - The registered command.
 * @param sources - The configs the entry is registered to run, repository-relative.
 * @returns One message per source under another config.
 */
export function checkConfigsRun(entrypoint: string, sources: readonly string[]): string[] {
  const words = wordsOf(entrypoint);
  const at = words.indexOf("--config");
  const named = at === -1 ? undefined : words[at + 1];
  return sources
    .filter((source) => {
      const file = source.replace(/#.*$/, "").split("/").at(-1) ?? "";
      return file !== "" && (named === undefined ? !DEFAULT_CONFIG.test(file) : file !== named);
    })
    .map((source) => `its command runs ${named ?? "vitest.config.*"}, not ${source}`);
}
