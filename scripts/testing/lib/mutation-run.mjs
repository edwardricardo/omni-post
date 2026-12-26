// @ts-check
/**
 * @file mutation-run.mjs
 * @description The pure core of the mutation command: the arguments it takes, the packages it
 *   accepts, where its reports go, the options one run of one package gives Stryker, the tests that
 *   never run under a mutant, and what a report says. It starts nothing and writes nothing;
 *   `scripts/testing/mutation.mjs` runs Stryker with it, and the root `stryker.config.mjs` and
 *   `vitest.mutation.config.ts` read the run from one variable, {@link RUN_VARIABLE}.
 *
 *   A MUTANT'S NAME is its file, its whole range, its mutator and its replacement. The start alone
 *   is not enough: `a && b` and `a` start at one column, each can become `true`, and a reader that
 *   keys them by the start counts two mutants as one.
 *
 *   A SURVIVOR IS CONFIRMED when it also survives the package's whole suite. Under `perTest` Stryker
 *   runs only the tests it saw cover the mutant, so a test that checks what an earlier one left
 *   behind never meets it, and the mutant reads as a survivor. The vitest runner ignores
 *   `coverageAnalysis` and is always `perTest`, so the confirmation runs vitest through Stryker's
 *   command runner, which knows no coverage. It chooses no test either: `vitest related` misses a
 *   test that imports its subject by a computed path, and exits 0 when it finds none.
 * @layer infrastructure
 */
import path from "node:path";
import { parseArgs } from "node:util";
import { isPositiveInteger } from "./open-pulls.mjs";
import { byCodeUnit, isObject, messageOf } from "./record-helpers.mjs";

/**
 * The variable that carries a run, as JSON, to Stryker's config and to every test runner.
 * `vitest.mutation.config.ts` spells it too: a TypeScript file cannot import this module, which
 * has no declarations.
 */
export const RUN_VARIABLE = "MUTATION_RUN";

/**
 * What Stryker's process takes from the caller's environment: what it needs to find programs and a
 * temporary directory. A list of what is refused would miss the next variable a schema reads, and
 * with it a real database or a provider's key.
 */
const CALLER_VARIABLES = Object.freeze(["PATH", "TMPDIR"]);

/** The one directory of the tree a report may be written in; git ignores it. */
const REPORT_DIRECTORY = "reports/mutation";

/**
 * The home of Stryker's process. A provider's SDK reads its credentials file from the home, and
 * Node asks the system for the caller's when the variable is missing, so it names this one.
 */
const HOME_DIRECTORY = `${REPORT_DIRECTORY}/home`;

/**
 * Node's arguments for whatever loads a package's own config, whose workspace imports resolve to
 * TypeScript source: tsx compiles it and the `development` condition selects it.
 */
export const NODE_ARGUMENTS = Object.freeze([
  ...["--import", "tsx", "--conditions", "development"],
  "--max-old-space-size=3000",
]);

/**
 * The shell command that runs, in the sandbox, the whole suite of the run's package. It ends with a
 * failure when it finds no test.
 */
const WHOLE_SUITE = [
  ...["node", ...NODE_ARGUMENTS, "node_modules/vitest/vitest.mjs", "run", "--bail", "1"],
  ...["--config", "vitest.mutation.config.ts"],
].join(" ");

/** The vitest configuration a package must hold to be mutated. */
const PACKAGE_CONFIG = "vitest.config.ts";

/** How many mutants run at once when the caller names no number. */
const DEFAULT_CONCURRENCY = 4;

/** Stryker's own limit for the first run, the one with no mutant, in minutes. */
const DRY_RUN_MINUTES = 5;

/**
 * The packages whose first run needs more: the API's holds one fork and thousands of tests
 * (`apps/api/vitest.config.ts`).
 * @type {ReadonlyMap<string, number>}
 */
const LONG_DRY_RUN_MINUTES = new Map([["apps/api", 40]]);

/** What no run mutates: a barrel, a declaration, a test, generated code. */
const NEVER_MUTATED = Object.freeze([
  "!**/index.ts",
  "!**/*.d.ts",
  "!**/*.{test,spec}.{ts,tsx}",
  "!**/*.generated.ts",
]);

/**
 * @typedef {object} Exclusion Tests that never run under a mutant.
 * @property {string} packageDir The package, repository-relative.
 * @property {string} pattern A glob, relative to the package.
 * @property {string} reason Why they cannot run there.
 */

/**
 * The tests left out of every run, each with its reason. An entry that matches no tracked file
 * stops the command ({@link staleExclusions}), so an entry leaves with its cause.
 * @type {readonly Exclusion[]}
 */
export const EXCLUDED_TESTS = Object.freeze([
  {
    packageDir: "apps/api",
    pattern: "tests/unit/scripts/**",
    reason: "it tests the repository's scripts, not the API: it starts platforms and runs git",
  },
  {
    packageDir: "apps/api",
    pattern: "tests/unit/sagaExecution.terminal-guard.test.ts",
    reason: "it asserts on the source text, which it finds through the working directory",
  },
]);

/**
 * @template T
 * @typedef {import("./record-helpers.mjs").Result<T>} Result
 */

/**
 * @typedef {object} MutationArguments
 * @property {string} packageDir The package, repository-relative, with no trailing slash.
 * @property {string[] | null} mutate The globs to mutate; `null` for the package's own sources.
 * @property {boolean} statics Whether static mutants run too.
 * @property {boolean} confirm Whether the survivors run again with the analysis off.
 * @property {number} concurrency
 * @property {string | null} out The report's file, as given.
 */

/**
 * @typedef {object} MutationRun One run of Stryker over one package.
 * @property {string} packageDir
 * @property {readonly string[] | null} mutate
 * @property {"perTest" | "off"} analysis `off` runs the package's whole suite against each mutant.
 * @property {boolean} statics
 * @property {number} concurrency
 * @property {readonly string[]} excludedTests Globs relative to the package, for vitest's `exclude`.
 * @property {string} report The JSON report's file, absolute.
 */

/**
 * @typedef {object} Mutant
 * @property {string} key Its file, range, mutator and replacement: its name in every run.
 * @property {string} pattern What Stryker's `mutate` takes to run it again ({@link patternOf}).
 * @property {string} file Its source file, repository-relative.
 * @property {string} status Stryker's word for what happened to it.
 */

/**
 * @typedef {object} Reading What one report says.
 * @property {Mutant[]} mutants
 * @property {boolean} coverage Whether the run knew which tests cover a mutant.
 * @property {Record<string, number>} totals How many mutants hold each status.
 * @property {string[]} idleTests The tests that cover a mutant and kill none, `<file>: <name>`. One
 *   that covers a mutant that hung is not among them.
 */

/**
 * @typedef {object} Confirmation The first run's survivors, by what the second run found.
 * @property {Mutant[]} confirmed Survived again: the ones that count.
 * @property {Mutant[]} refuted Ended otherwise: the first run's coverage missed a test.
 * @property {Mutant[]} unmeasured Not in the second report, so neither.
 */

/**
 * @description Reads the command's arguments.
 * @param {readonly string[]} argv The arguments, without node and the script.
 * @returns {Result<MutationArguments>} The arguments, or why they are refused.
 */
export function parseMutationArgs(argv) {
  /** @type {ReturnType<typeof readFlags>} */
  let flags;
  try {
    flags = readFlags(argv);
  } catch (error) {
    return { error: messageOf(error) };
  }
  if (flags.package === undefined || flags.package === "") {
    return { error: "--package names no directory" };
  }
  const concurrency = Number(flags.concurrency ?? DEFAULT_CONCURRENCY);
  if (!isPositiveInteger(concurrency)) {
    return { error: `--concurrency ${flags.concurrency} is no positive integer` };
  }
  const mutate = flags.mutate?.split(",").filter((glob) => glob !== "") ?? null;
  if (mutate?.length === 0) return { error: "--mutate names no glob" };
  return {
    value: {
      packageDir: path.posix.normalize(flags.package).replace(/\/$/, ""),
      mutate,
      statics: flags.static ?? false,
      confirm: flags.confirm ?? false,
      concurrency,
      out: flags.out ?? null,
    },
  };
}

/**
 * @description Splits the arguments into their flags.
 * @param {readonly string[]} argv
 * @returns The value of each flag given.
 * @throws {TypeError} On a flag it does not know, one without its value, or one given twice, of
 *   which `parseArgs` would keep the last value and say nothing.
 */
function readFlags(argv) {
  const { values, tokens } = parseArgs({
    args: [...argv],
    options: {
      package: { type: "string" },
      mutate: { type: "string" },
      static: { type: "boolean" },
      confirm: { type: "boolean" },
      concurrency: { type: "string" },
      out: { type: "string" },
    },
    tokens: true,
  });
  const names = tokens.flatMap((token) => (token.kind === "option" ? [token.name] : []));
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated !== undefined) throw new TypeError(`--${repeated} is given more than once`);
  return values;
}

/**
 * @description Says why a directory cannot be mutated.
 * @param {string} packageDir Repository-relative.
 * @param {readonly string[]} manifests The manifest of every workspace package.
 * @param {readonly string[]} tracked Every tracked file.
 * @returns {string | null} The refusal, or `null` for a workspace package with a vitest config.
 */
export function packageRefusal(packageDir, manifests, tracked) {
  if (!manifests.includes(`${packageDir}/package.json`)) {
    return `${packageDir} is no workspace package`;
  }
  return tracked.includes(`${packageDir}/${PACKAGE_CONFIG}`)
    ? null
    : `${packageDir} has no ${PACKAGE_CONFIG}`;
}

/**
 * @description Decides where the two reports go. Inside the tree only the ignored report
 *   directory takes one, so a run leaves nothing a commit could pick up.
 * @param {string} root The repository root, absolute.
 * @param {string} packageDir Repository-relative.
 * @param {string | null} out The file asked for, absolute or relative to the root.
 * @returns {Result<{ first: string, confirm: string, ours: boolean }>} The absolute file of each
 *   run's report and whether they lie in the report directory, whose files are the command's to
 *   replace; or the refusal.
 */
export function reportFiles(root, packageDir, out) {
  const fallback = `${REPORT_DIRECTORY}/${packageDir.replaceAll("/", "-")}.json`;
  const first = path.resolve(root, out ?? fallback);
  const inside = path.relative(root, first);
  const outsideTree = inside.split(path.sep)[0] === ".." || path.isAbsolute(inside);
  if (!outsideTree && !inside.startsWith(`${REPORT_DIRECTORY}/`)) {
    return { error: `--out ${out} lies inside the tree and outside ${REPORT_DIRECTORY}/` };
  }
  const confirm = `${first.replace(/\.json$/, "")}.confirm.json`;
  return { value: { first, confirm, ours: !outsideTree } };
}

/**
 * @description Lists the globs of the sources a run mutates.
 * @param {{ packageDir: string, mutate: readonly string[] | null }} run
 * @returns {readonly string[]} The caller's, or the package's own sources.
 */
export function sourceGlobs({ packageDir, mutate }) {
  return mutate ?? [`${packageDir}/src/**/*.{ts,tsx}`];
}

/**
 * @description Names the globs that give a run no source. Stryker only warns of one, and ends well
 *   with no mutant, so a mistyped glob would read as a clean result.
 * @param {readonly string[]} globs A range after one is left out of the match; one that starts with
 *   `!` takes files away and is not judged.
 * @param {(glob: string) => readonly string[]} find The files a glob matches.
 * @returns {string[]}
 */
export function globsWithoutSource(globs, find) {
  /** @type {(file: string) => boolean} */
  const mutable = (file) =>
    NEVER_MUTATED.every((glob) => !path.posix.matchesGlob(file, glob.slice(1)));
  return globs.filter((glob) => {
    if (glob.startsWith("!")) return false;
    return !find(glob.replace(/:\d+(?::\d+)?-\d+(?::\d+)?$/, "")).some(mutable);
  });
}

/**
 * @description Builds the whole environment of Stryker's process, and so of every test under a
 *   mutant.
 * @param {string} root The repository root, absolute.
 * @param {Readonly<Record<string, string | undefined>>} caller The caller's environment.
 * @param {ReadonlyMap<string, string>} platform The platform's variables, generated.
 * @param {MutationRun} run
 * @returns {Record<string, string> & { HOME: string }} Its home is a path nobody has created yet.
 */
export function strykerEnvironment(root, caller, platform, run) {
  const kept = CALLER_VARIABLES.flatMap((key) => {
    const value = caller[key];
    return value === undefined ? [] : [[key, value]];
  });
  return {
    ...Object.fromEntries(kept),
    ...Object.fromEntries(platform),
    HOME: path.join(root, HOME_DIRECTORY),
    // Vitest records a missing snapshot unless it runs in CI, so without `CI` a mutant would write
    // the snapshot it is then held to.
    CI: "1",
    [RUN_VARIABLE]: JSON.stringify(run),
  };
}

/**
 * @description Lists the tests a package's runs leave out.
 * @param {readonly Exclusion[]} exclusions
 * @param {string} packageDir Repository-relative.
 * @returns {string[]} Globs relative to the package, for vitest's `exclude`.
 */
export function excludedTestsOf(exclusions, packageDir) {
  return exclusions
    .filter((entry) => entry.packageDir === packageDir)
    .map(({ pattern }) => pattern);
}

/**
 * @description Names the exclusions that hide nothing any more.
 * @param {readonly Exclusion[]} exclusions
 * @param {readonly string[]} tracked Every tracked file.
 * @returns {string[]} The repository-relative glob of each entry no file matches.
 */
export function staleExclusions(exclusions, tracked) {
  return exclusions
    .map(({ packageDir, pattern }) => `${packageDir}/${pattern}`)
    .filter((glob) => !tracked.some((file) => path.posix.matchesGlob(file, glob)));
}

/**
 * @description Gives the options that change from one run to the next; `stryker.config.mjs` holds
 *   the ones that do not. A type-only file needs no pattern: it holds nothing to mutate.
 * @param {string | undefined} text The value of {@link RUN_VARIABLE}. Without it nothing is
 *   mutated, since a bare `stryker run` names no package.
 * @returns {Record<string, unknown>} Stryker's options.
 */
export function runOptions(text) {
  if (text === undefined) return { mutate: [] };
  /** @type {MutationRun} */
  const run = JSON.parse(text);
  return {
    mutate: [...sourceGlobs(run), ...NEVER_MUTATED],
    coverageAnalysis: run.analysis,
    // Stryker refuses `ignoreStatic` without the per-test analysis, which is what finds them.
    ignoreStatic: run.analysis === "perTest" && !run.statics,
    concurrency: run.concurrency,
    dryRunTimeoutMinutes: LONG_DRY_RUN_MINUTES.get(run.packageDir) ?? DRY_RUN_MINUTES,
    jsonReporter: { fileName: run.report },
    ...(run.analysis === "off" && {
      testRunner: "command",
      testRunnerNodeArgs: [],
      commandRunner: { command: WHOLE_SUITE },
    }),
  };
}

/**
 * @description Lists the objects a report's field holds.
 * @param {unknown} value
 * @returns {Record<string, unknown>[]} Its objects; none when it is no list.
 */
function objectsOf(value) {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

/**
 * @description Words where a mutant is.
 * @param {Record<string, unknown>} mutant
 * @param {number} firstColumn The number of a line's first column.
 * @returns {string} `<line>:<column>-<line>:<column>`, a `?` for an end the report does not give.
 */
function rangeOf(mutant, firstColumn) {
  const location = isObject(mutant["location"]) ? mutant["location"] : {};
  return [location["start"], location["end"]]
    .map((point) =>
      isObject(point) ? `${point["line"]}:${Number(point["column"]) - 1 + firstColumn}` : "?"
    )
    .join("-");
}

/**
 * @description Gives the pattern that makes Stryker mutate a place again: the file and the range,
 *   or the whole file when its path holds a character a glob gives a meaning, as `[id]` does.
 *   Stryker refuses a range beside a glob, and nothing can escape the character: it reads a
 *   backslash as a separator. So `?`, which matches any one character, stands for it.
 * @param {string} file Repository-relative.
 * @param {Record<string, unknown>} mutant
 * @returns {string}
 */
function patternOf(file, mutant) {
  const glob = file.replaceAll(/[[\](){}*!+@]/g, "?");
  // A report counts columns from 1, a pattern from 0.
  return glob === file ? `${file}:${rangeOf(mutant, 0)}` : glob;
}

/**
 * @description Reads one mutant of a report.
 * @param {string} file Its source file, repository-relative.
 * @param {Record<string, unknown>} mutant
 * @returns {Mutant}
 */
function readMutant(file, mutant) {
  return {
    key: `${file}:${rangeOf(mutant, 1)} ${mutant["mutatorName"]} -> ${mutant["replacement"]}`,
    pattern: patternOf(file, mutant),
    file,
    status: String(mutant["status"]),
  };
}

/**
 * @description Reads one JSON report of Stryker.
 * @param {string} text The report, in the mutation testing report schema.
 * @returns {Result<Reading>} What it says, or why it is no report.
 */
export function readReport(text) {
  /** @type {unknown} */
  let report;
  try {
    report = JSON.parse(text);
  } catch (error) {
    return { error: `the report is not JSON: ${messageOf(error)}` };
  }
  if (!isObject(report) || !isObject(report["files"])) {
    return { error: "the report names no files" };
  }
  // The report's schema makes the test files optional.
  const testFiles = isObject(report["testFiles"]) ? report["testFiles"] : {};
  /** @type {Mutant[]} */
  const mutants = [];
  /** @type {Record<string, number>} */
  const totals = {};
  let coverage = false;
  const covering = new Set();
  const killing = new Set();
  for (const [file, source] of Object.entries(report["files"])) {
    for (const mutant of objectsOf(isObject(source) ? source["mutants"] : null)) {
      const read = readMutant(file, mutant);
      mutants.push(read);
      totals[read.status] = (totals[read.status] ?? 0) + 1;
      coverage ||= mutant["coveredBy"] !== undefined;
      for (const id of [mutant["coveredBy"] ?? []].flat()) covering.add(id);
      // A mutant that hangs names no killer, so any test that covers it may have been the one.
      const killers = read.status === "Timeout" ? mutant["coveredBy"] : mutant["killedBy"];
      for (const id of [killers ?? []].flat()) killing.add(id);
    }
  }
  const idleTests = Object.entries(testFiles).flatMap(([file, suite]) =>
    objectsOf(isObject(suite) ? suite["tests"] : null)
      .filter(({ id }) => covering.has(id) && !killing.has(id))
      .map(({ name }) => `${file}: ${name}`)
  );
  return { value: { mutants, coverage, totals, idleTests: idleTests.sort(byCodeUnit) } };
}

/**
 * @description Lists what a confirmation runs again: each mutant runs the package's whole suite,
 *   so one that did not survive would cost much and tell nothing.
 * @param {Reading} reading
 * @returns {string[]} The pattern of each survivor, once.
 */
export function survivorRanges({ mutants }) {
  const survivors = mutants.filter(({ status }) => status === "Survived");
  return [...new Set(survivors.map(({ pattern }) => pattern))];
}

/**
 * @description Sorts the first run's survivors by what the run with the analysis off found.
 * @param {Reading} first
 * @param {Reading} second
 * @returns {Confirmation}
 */
export function confirmSurvivors(first, second) {
  const again = new Map(second.mutants.map(({ key, status }) => [key, status]));
  const survivors = first.mutants.filter(({ status }) => status === "Survived");
  return {
    confirmed: survivors.filter(({ key }) => again.get(key) === "Survived"),
    refuted: survivors.filter(({ key }) => again.has(key) && again.get(key) !== "Survived"),
    unmeasured: survivors.filter(({ key }) => !again.has(key)),
  };
}
