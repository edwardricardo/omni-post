/**
 * @file mutationRun.test.ts
 * @description Pins the mutation command. First its pure core,
 *   `scripts/testing/lib/mutation-run.mjs`: the arguments it takes and refuses, the packages it
 *   accepts, where a report may be written, the options one run of a package gives Stryker, the
 *   tests left out with their reasons, and the reading and the comparison of two reports. Then the
 *   command, `scripts/testing/mutation.mjs`, through `main(argv, seams)` over this repository, with
 *   the start of Stryker's process replaced by a seam that writes the report it is asked for, so the
 *   environment that process would get is read as it is. Git runs for real. Last, the vitest
 *   configuration of a run, `vitest.mutation.config.ts`, over the API's own.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Result<T> = { value: T } | { error: string };

interface Arguments {
  readonly packageDir: string;
  readonly mutate: readonly string[] | null;
  readonly statics: boolean;
  readonly confirm: boolean;
  readonly concurrency: number;
  readonly out: string | null;
}

interface Run {
  readonly packageDir: string;
  readonly mutate: readonly string[] | null;
  readonly analysis: "perTest" | "off";
  readonly statics: boolean;
  readonly concurrency: number;
  readonly excludedTests: readonly string[];
  readonly report: string;
}

interface Exclusion {
  readonly packageDir: string;
  readonly pattern: string;
  readonly reason: string;
}

interface Mutant {
  readonly key: string;
  readonly pattern: string;
  readonly file: string;
  readonly status: string;
}

interface Reading {
  readonly mutants: readonly Mutant[];
  readonly coverage: boolean;
  readonly totals: Readonly<Record<string, number>>;
  readonly idleTests: readonly string[];
}

interface Confirmation {
  readonly confirmed: readonly Mutant[];
  readonly refuted: readonly Mutant[];
  readonly unmeasured: readonly Mutant[];
}

interface StrykerOptions {
  readonly mutate: readonly string[];
  readonly coverageAnalysis: string;
  readonly ignoreStatic: boolean;
  readonly testRunner: string;
  readonly testRunnerNodeArgs: readonly string[];
  readonly commandRunner: { readonly command: string };
  readonly concurrency: number;
  readonly dryRunTimeoutMinutes: number;
  readonly jsonReporter: { readonly fileName: string };
}

interface CoreModule {
  readonly RUN_VARIABLE: string;
  readonly EXCLUDED_TESTS: readonly Exclusion[];
  readonly parseMutationArgs: (argv: readonly string[]) => Result<Arguments>;
  readonly packageRefusal: (
    packageDir: string,
    manifests: readonly string[],
    tracked: readonly string[]
  ) => string | null;
  readonly reportFiles: (
    root: string,
    packageDir: string,
    out: string | null
  ) => Result<{ first: string; confirm: string; ours: boolean }>;
  readonly staleExclusions: (
    exclusions: readonly Exclusion[],
    tracked: readonly string[]
  ) => readonly string[];
  readonly runOptions: (text: string | undefined) => Partial<StrykerOptions>;
  readonly readReport: (text: string) => Result<Reading>;
  readonly survivorRanges: (reading: Reading) => readonly string[];
  readonly confirmSurvivors: (first: Reading, second: Reading) => Confirmation;
}

/** How the process of Stryker ended, as `spawnSync` tells it. */
interface Ended {
  readonly status: number | null;
  readonly signal: string | null;
  readonly error?: Error;
}

type Environment = Readonly<Record<string, string | undefined>>;

interface Seams {
  readonly spawn: (
    command: string,
    args: readonly string[],
    options: { readonly env: Environment }
  ) => Ended;
  readonly env: Environment;
  readonly exclusions: readonly Exclusion[];
}

/** The part of a vitest configuration a mutation run changes. */
interface VitestConfig {
  readonly root?: string;
  readonly cacheDir?: string;
  readonly test: {
    readonly fsModuleCachePath?: string;
    readonly include?: readonly string[];
    readonly exclude?: readonly string[];
    readonly setupFiles?: readonly string[];
  };
}

interface VitestModule {
  readonly default: (env: unknown, text?: string) => Promise<VitestConfig>;
}

interface CliModule {
  readonly main: (argv: readonly string[], seams: Seams) => { code: number; output: string };
}

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const core = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/mutation-run.mjs")
)) as CoreModule;
const cli = (await import(path.join(REPO_ROOT, "scripts/testing/mutation.mjs"))) as CliModule;

const vitest = (await import(path.join(REPO_ROOT, "vitest.mutation.config.ts"))) as VitestModule;

/** The parts of Stryker that judge a pattern of `mutate` before a run and then look files up. */
interface StrykerPatterns {
  readonly Minimatch: new (pattern: string) => { hasMagic(): boolean };
  readonly FileMatcher: new (
    pattern: string,
    allowHiddenFiles: boolean
  ) => { matches(file: string): boolean };
  readonly MUTATION_RANGE_REGEX: RegExp;
}

/** Loads them from the installed package, with the minimatch that package resolves. */
async function loadStryker(): Promise<StrykerPatterns> {
  const manifest = realpathSync(
    path.join(REPO_ROOT, "node_modules/@stryker-mutator/core/package.json")
  );
  const source = path.join(path.dirname(manifest), "dist/src");
  return {
    ...(createRequire(manifest)("minimatch") as Pick<StrykerPatterns, "Minimatch">),
    ...((await import(path.join(source, "config/file-matcher.js"))) as Pick<
      StrykerPatterns,
      "FileMatcher"
    >),
    ...((await import(path.join(source, "fs/mutate-pattern-constants.js"))) as Pick<
      StrykerPatterns,
      "MUTATION_RANGE_REGEX"
    >),
  };
}

const PACKAGE = "packages/core/accounts";
const ENDED_WELL: Ended = { status: 0, signal: null };
const SOURCE = `${PACKAGE}/src/DeleteAccountUseCase.ts`;

/** One mutant as Stryker's JSON report holds it. */
interface ReportMutant {
  readonly id: string;
  readonly mutatorName: string;
  readonly replacement: string;
  readonly status: string;
  readonly coveredBy: readonly string[];
  readonly killedBy: readonly string[];
  readonly location: {
    readonly start: { readonly line: number; readonly column: number };
    readonly end: { readonly line: number; readonly column: number };
  };
}

function makeMutant(overrides: Partial<ReportMutant> = {}): ReportMutant {
  return {
    id: "0",
    mutatorName: "ConditionalExpression",
    replacement: "true",
    status: "Killed",
    coveredBy: ["t1"],
    killedBy: ["t1"],
    location: { start: { line: 4, column: 7 }, end: { line: 4, column: 12 } },
    ...overrides,
  };
}

/** What the command runner reports: every mutant without the tests that cover it. */
function makeReportWithoutCoverage(mutants: readonly ReportMutant[]): string {
  return makeReport(mutants.map(({ coveredBy: _coveredBy, ...mutant }) => mutant));
}

/** A report over one source file, with three tests: `t1`, `t2` and `t3`. */
function makeReport(mutants: readonly Omit<ReportMutant, "coveredBy">[]): string {
  return JSON.stringify({
    schemaVersion: "1",
    files: { [SOURCE]: { language: "typescript", source: "", mutants } },
    testFiles: {
      [`${PACKAGE}/tests/one.test.ts`]: {
        tests: [
          { id: "t1", name: "one > kills" },
          { id: "t2", name: "one > only runs" },
          { id: "t3", name: "one > also runs" },
        ],
      },
    },
  });
}

function makeRun(overrides: Partial<Run> = {}): Run {
  return {
    packageDir: PACKAGE,
    mutate: null,
    analysis: "perTest",
    statics: false,
    concurrency: 4,
    excludedTests: [],
    report: "/tmp/report.json",
    ...overrides,
  };
}

function optionsOf(overrides: Partial<Run> = {}): Partial<StrykerOptions> {
  return core.runOptions(JSON.stringify(makeRun(overrides)));
}

function valueOf<T>(result: Result<T>): T {
  if ("error" in result) throw new Error(result.error);
  return result.value;
}

function errorOf<T>(result: Result<T>): string {
  if ("value" in result) throw new Error("expected a refusal");
  return result.error;
}

function readingOf(mutants: readonly ReportMutant[]): Reading {
  return valueOf(core.readReport(makeReport(mutants)));
}

describe("parseMutationArgs", () => {
  it("returns every option when each flag is given", () => {
    const parsed = core.parseMutationArgs([
      ...["--package", "./packages/core/accounts/", "--mutate", "a/*.ts,b/*.ts"],
      ...["--static", "--confirm", "--concurrency", "2", "--out", "r.json"],
    ]);

    expect(parsed).toEqual({
      value: {
        packageDir: PACKAGE,
        mutate: ["a/*.ts", "b/*.ts"],
        statics: true,
        confirm: true,
        concurrency: 2,
        out: "r.json",
      },
    });
  });

  it("leaves static mutants and the confirmation out when only the package is given", () => {
    const parsed = valueOf(core.parseMutationArgs(["--package", PACKAGE]));

    expect(parsed).toMatchObject({ mutate: null, statics: false, confirm: false, out: null });
  });

  it("refuses a run with no package", () => {
    expect(errorOf(core.parseMutationArgs([]))).toContain("--package");
  });

  it.each(["0", "-1", "1.5", "two"])("refuses the concurrency %s", (concurrency) => {
    const parsed = core.parseMutationArgs(["--package", PACKAGE, `--concurrency=${concurrency}`]);

    expect(errorOf(parsed)).toContain("--concurrency");
  });

  it("refuses a flag it does not know", () => {
    expect(errorOf(core.parseMutationArgs(["--package", PACKAGE, "--all"]))).toContain("--all");
  });

  it.each([
    ["--package", "a", "--package", "b"],
    ["--package", "a", "--mutate", "a/*.ts", "--mutate", "b/*.ts"],
  ])("refuses a flag given twice, whose first value would be lost: %s %s %s %s", (...argv) => {
    expect(errorOf(core.parseMutationArgs(argv))).toContain("more than once");
  });

  it("refuses an empty list of globs", () => {
    expect(errorOf(core.parseMutationArgs(["--package", PACKAGE, "--mutate", ","]))).toContain(
      "--mutate"
    );
  });
});

describe("packageRefusal", () => {
  const manifests = ["package.json", `${PACKAGE}/package.json`, "packages/bare/package.json"];
  const tracked = [...manifests, `${PACKAGE}/vitest.config.ts`, "tools/x/vitest.config.ts"];

  it("accepts a workspace package that holds a vitest config", () => {
    expect(core.packageRefusal(PACKAGE, manifests, tracked)).toBeNull();
  });

  it("refuses a directory the workspace globs do not reach, vitest config or not", () => {
    expect(core.packageRefusal("tools/x", manifests, tracked)).toBe(
      "tools/x is no workspace package"
    );
  });

  it("refuses a workspace package without a vitest config", () => {
    expect(core.packageRefusal("packages/bare", manifests, tracked)).toBe(
      "packages/bare has no vitest.config.ts"
    );
  });
});

describe("reportFiles", () => {
  it("writes under reports/mutation when no file is named", () => {
    expect(core.reportFiles("/repo", PACKAGE, null)).toEqual({
      value: {
        first: "/repo/reports/mutation/packages-core-accounts.json",
        confirm: "/repo/reports/mutation/packages-core-accounts.confirm.json",
        ours: true,
      },
    });
  });

  it("accepts a file outside the tree", () => {
    expect(core.reportFiles("/repo", PACKAGE, "/elsewhere/a.json")).toEqual({
      value: { first: "/elsewhere/a.json", confirm: "/elsewhere/a.confirm.json", ours: false },
    });
  });

  it.each([
    "a.json",
    "..a.json",
    "docs/a.json",
    "reports/a.json",
    "/repo/reports/mutation-x/a.json",
  ])("refuses %s, inside the tree and outside reports/mutation", (out) => {
    expect(errorOf(core.reportFiles("/repo", PACKAGE, out))).toContain("reports/mutation/");
  });

  it("names only paths git ignores, with the sandbox Stryker copies the tree to", () => {
    const { first } = valueOf(core.reportFiles(REPO_ROOT, PACKAGE, null));
    const paths = [path.relative(REPO_ROOT, first), ".stryker-tmp/sandbox-1/package.json"];

    const ignored = execFileSync("git", ["check-ignore", "--no-index", ...paths], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });

    expect(ignored.trim().split("\n")).toEqual(paths);
  });
});

describe("runOptions", () => {
  it("mutates the package's sources and none of its indexes, declarations and tests", () => {
    const patterns = optionsOf().mutate ?? [];
    const mutated = (file: string): boolean =>
      patterns.some((p) => !p.startsWith("!") && path.matchesGlob(file, p)) &&
      !patterns.some((p) => p.startsWith("!") && path.matchesGlob(file, p.slice(1)));

    expect(
      [
        SOURCE,
        `${PACKAGE}/src/view/Panel.tsx`,
        `${PACKAGE}/src/index.ts`,
        `${PACKAGE}/src/ports/index.ts`,
        `${PACKAGE}/src/shim.d.ts`,
        `${PACKAGE}/src/a.test.ts`,
        `${PACKAGE}/src/client.generated.ts`,
        "packages/core/projects/src/a.ts",
      ].filter(mutated)
    ).toEqual([SOURCE, `${PACKAGE}/src/view/Panel.tsx`]);
  });

  it("mutates the named globs in place of the package's sources", () => {
    const { mutate } = optionsOf({ mutate: ["apps/api/src/security/**/*.ts"] });

    expect(mutate?.filter((pattern) => !pattern.startsWith("!"))).toEqual([
      "apps/api/src/security/**/*.ts",
    ]);
  });

  it("leaves static mutants out until they are asked for", () => {
    expect([optionsOf().ignoreStatic, optionsOf({ statics: true }).ignoreStatic]).toEqual([
      true,
      false,
    ]);
  });

  it("keeps static mutants when the analysis is off, which Stryker refuses to combine", () => {
    expect(optionsOf({ analysis: "off" })).toMatchObject({
      coverageAnalysis: "off",
      ignoreStatic: false,
    });
  });

  it("runs the package's whole suite by command when the analysis is off, and chooses no test", () => {
    const { testRunner, testRunnerNodeArgs, commandRunner } = optionsOf({ analysis: "off" });

    expect([testRunner, testRunnerNodeArgs, commandRunner?.command]).toEqual([
      "command",
      [],
      "node --import tsx --conditions development --max-old-space-size=3000 " +
        "node_modules/vitest/vitest.mjs run --bail 1 --config vitest.mutation.config.ts",
    ]);
  });

  it("leaves the runner to the configuration when the analysis is on", () => {
    expect(optionsOf()).not.toHaveProperty("testRunner");
  });

  it("gives the API's first run more time than another package's", () => {
    const minutes = [PACKAGE, "apps/api"].map(
      (packageDir) => optionsOf({ packageDir }).dryRunTimeoutMinutes
    );

    expect(minutes).toEqual([5, 40]);
  });

  it("passes the concurrency and the report's path through", () => {
    expect(optionsOf({ concurrency: 2, report: "/r.json" })).toMatchObject({
      concurrency: 2,
      jsonReporter: { fileName: "/r.json" },
    });
  });

  it("mutates nothing when Stryker runs without the command", () => {
    expect(core.runOptions(undefined)).toEqual({ mutate: [] });
  });
});

describe("stryker.config.mjs", () => {
  it("runs every test of the package, whatever it imports, and fails when there is none", async () => {
    const { default: options } = (await import(path.join(REPO_ROOT, "stryker.config.mjs"))) as {
      default: { readonly vitest: { readonly related: boolean }; readonly allowEmpty?: boolean };
    };

    expect([options.vitest.related, options.allowEmpty ?? false]).toEqual([false, false]);
  });

  it("copies the files it does not mutate byte for byte", async () => {
    const { default: options } = (await import(path.join(REPO_ROOT, "stryker.config.mjs"))) as {
      default: { readonly disableTypeChecks?: boolean };
    };

    expect(options.disableTypeChecks).toBe(false);
  });
});

describe("the tests left out", () => {
  it("names an entry that matches no file", () => {
    const entry = { packageDir: PACKAGE, pattern: "tests/gone/**", reason: "gone" };

    const stale = core.staleExclusions([entry], [`${PACKAGE}/tests/unit/a.test.ts`]);

    expect(stale).toEqual([`${PACKAGE}/tests/gone/**`]);
  });

  it("holds no entry whose files left this repository", () => {
    const tracked = execFileSync("git", ["ls-files"], { cwd: REPO_ROOT, encoding: "utf8" });

    expect(core.staleExclusions(core.EXCLUDED_TESTS, tracked.split("\n"))).toEqual([]);
  });
});

describe("readReport", () => {
  it("counts two mutants that start at one place and end at two", () => {
    const wider = { start: { line: 4, column: 7 }, end: { line: 4, column: 20 } };

    const { totals, mutants } = readingOf([
      makeMutant(),
      makeMutant({ id: "1", location: wider }),
      makeMutant({ id: "2", status: "Survived", replacement: "false" }),
    ]);

    expect([totals, new Set(mutants.map(({ key }) => key)).size]).toEqual([
      { Killed: 2, Survived: 1 },
      3,
    ]);
  });

  it("names a test that covers a mutant and kills none", () => {
    const { idleTests } = readingOf([makeMutant({ coveredBy: ["t1", "t2"] })]);

    expect(idleTests).toEqual([`${PACKAGE}/tests/one.test.ts: one > only runs`]);
  });

  it("names the idle tests in one order, whatever the report's", () => {
    const { idleTests } = readingOf([makeMutant({ coveredBy: ["t1", "t2", "t3"] })]);

    expect(idleTests).toEqual([
      `${PACKAGE}/tests/one.test.ts: one > also runs`,
      `${PACKAGE}/tests/one.test.ts: one > only runs`,
    ]);
  });

  it("does not name a test that covers a mutant that hung, which it may have killed", () => {
    const hung = makeMutant({ status: "Timeout", coveredBy: ["t2"], killedBy: [] });

    expect(readingOf([makeMutant(), hung]).idleTests).toEqual([]);
  });

  it("does not name a test that covers no mutant", () => {
    expect(readingOf([makeMutant()]).idleTests).toEqual([]);
  });

  it("reads a report that names no test files, which its schema allows", () => {
    const { files } = JSON.parse(makeReport([makeMutant()])) as { files: unknown };

    expect(valueOf(core.readReport(JSON.stringify({ files })))).toMatchObject({
      totals: { Killed: 1 },
      idleTests: [],
    });
  });

  it.each(["{", "[]", '{"testFiles":{}}'])("refuses %s, which is no report", (text) => {
    expect(errorOf(core.readReport(text))).toContain("report");
  });
});

describe("survivorRanges", () => {
  const survivor = makeMutant({ status: "Survived", killedBy: [] });

  it("names the range of each survivor once, its columns from zero, and no other mutant", () => {
    const elsewhere = { start: { line: 9, column: 1 }, end: { line: 10, column: 3 } };

    const ranges = core.survivorRanges(
      readingOf([
        survivor,
        { ...survivor, id: "1", replacement: "false" },
        makeMutant({ id: "2", location: elsewhere }),
      ])
    );

    expect(ranges).toEqual([`${SOURCE}:4:6-4:11`]);
  });

  it.each([
    [SOURCE, `${SOURCE}x`],
    [
      "apps/client/app/(portal)/posts/[id]/page.tsx",
      "apps/client/app/(portal)/posts/[ids]/page.tsx",
    ],
    ["apps/client/app/(portal)/page.tsx", "apps/client/app/(portals)/page.tsx"],
    ["apps/client/app/[locale]/page.tsx", "apps/client/app/[locales]/page.tsx"],
    ["a/{b}/c.ts", "a/{bb}/c.ts"],
    ["a/@b/c+d!.ts", "a/@b/c+dd!.ts"],
  ])("gives a pattern Stryker accepts, which finds %s and not %s", async (file, other) => {
    const { Minimatch, FileMatcher, MUTATION_RANGE_REGEX } = await loadStryker();
    const report = JSON.stringify({ files: { [file]: { mutants: [survivor] } } });

    const [pattern = ""] = core.survivorRanges(valueOf(core.readReport(report)));

    const range = MUTATION_RANGE_REGEX.exec(pattern);
    const refused = range !== null && new Minimatch(pattern).hasMagic();
    const matcher = new FileMatcher(range?.[1] ?? pattern, false);
    expect([refused, matcher.matches(file), matcher.matches(other)]).toEqual([false, true, false]);
  });
});

describe("the coverage of a report", () => {
  it("tells a run that measured it, for one mutant alone, from one that did not", () => {
    const { coveredBy: _coveredBy, ...unmeasured } = makeMutant({ id: "1", replacement: "false" });
    const measured = valueOf(
      core.readReport(
        JSON.stringify({
          files: { [SOURCE]: { mutants: [makeMutant({ coveredBy: [] }), unmeasured] } },
        })
      )
    );
    const report = JSON.stringify({
      files: { [SOURCE]: { mutants: [{ ...makeMutant(), coveredBy: undefined }] } },
    });

    expect([measured.coverage, valueOf(core.readReport(report)).coverage]).toEqual([true, false]);
  });
});

describe("the vitest configuration of a run", () => {
  it("roots the package's own configuration at it and adds the tests the run leaves out", async () => {
    const run = makeRun({ packageDir: "apps/api", excludedTests: ["tests/unit/scripts/**"] });
    const own = (await import(path.join(REPO_ROOT, "apps/api/vitest.config.ts"))) as {
      default: VitestConfig;
    };

    const { root, test } = await vitest.default({}, JSON.stringify(run));

    expect(root).toBe(path.join(REPO_ROOT, "apps/api"));
    expect(test.setupFiles).toEqual(own.default.test.setupFiles);
    expect(test.exclude).toEqual([...(own.default.test.exclude ?? []), "tests/unit/scripts/**"]);
  });

  it("keeps vitest's two caches in the copy Stryker works on, never in the shared node_modules", async () => {
    const { cacheDir, test } = await vitest.default({}, JSON.stringify(makeRun()));

    const inside = [cacheDir, test.fsModuleCachePath].map((directory = "") =>
      path.relative(REPO_ROOT, directory)
    );
    expect(inside).toEqual([".stryker-tmp/vite", ".stryker-tmp/vitest-modules"]);
  });

  it("collects no test without a run", async () => {
    expect(await vitest.default({})).toEqual({ test: { include: [] } });
  });
});

describe("confirmSurvivors", () => {
  const survivor = makeMutant({ status: "Survived", killedBy: [] });

  it("counts a survivor only when it survives with the analysis off", () => {
    const other = { ...survivor, id: "1", replacement: "false" };

    const result = core.confirmSurvivors(
      readingOf([survivor, other]),
      readingOf([survivor, { ...other, status: "Killed" }])
    );

    expect([result.confirmed.length, result.refuted.length, result.unmeasured.length]).toEqual([
      1, 1, 0,
    ]);
  });

  it("confirms no survivor the second run did not measure", () => {
    const result = core.confirmSurvivors(readingOf([survivor]), readingOf([]));

    expect([result.confirmed.length, result.refuted.length, result.unmeasured.length]).toEqual([
      0, 0, 1,
    ]);
  });

  it("ignores a mutant that survives in the second run alone", () => {
    const result = core.confirmSurvivors(readingOf([makeMutant()]), readingOf([survivor]));

    expect(result.confirmed).toEqual([]);
  });
});

describe("the command", () => {
  let scratch = "";
  let out = "";

  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "mutation-run-"));
    out = path.join(scratch, "report.json");
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    for (const name of ["", ".json", ".confirm.json"]) {
      rmSync(`${inTree()}${name}`, { recursive: true, force: true });
    }
  });

  /** A name of this case alone in the directory of the tree that takes reports. */
  function inTree(): string {
    return path.join(REPO_ROOT, "reports/mutation", path.basename(scratch));
  }

  /** Runs the command, `spawn` in place of the start of Stryker's process. */
  function commandWith(
    spawn: (run: Run, env: Environment) => Ended,
    flags: readonly string[] = ["--package", PACKAGE],
    seams: Partial<Seams> = {}
  ): { code: number; output: string; runs: Run[] } {
    const runs: Run[] = [];
    const result = cli.main(flags.includes("--out") ? flags : ["--out", out, ...flags], {
      spawn: (_command, _args, { env }) => {
        const run = JSON.parse(env[core.RUN_VARIABLE] ?? "null") as Run;
        runs.push(run);
        return spawn(run, env);
      },
      env: {},
      exclusions: core.EXCLUDED_TESTS,
      ...seams,
    });
    return { ...result, runs };
  }

  /** Runs the command with a Stryker that writes one report for each analysis. */
  function command(
    flags: readonly string[],
    reports: Partial<Record<Run["analysis"], readonly ReportMutant[]>>
  ): { code: number; output: string; runs: Run[] } {
    return commandWith((run) => {
      const write = run.analysis === "off" ? makeReportWithoutCoverage : makeReport;
      writeFileSync(run.report, write(reports[run.analysis] ?? []));
      return ENDED_WELL;
    }, flags);
  }

  it("gives Stryker generated variables and none of the caller's but the ones it needs to run", () => {
    const seen: Environment[] = [];
    const caller = {
      PATH: "/usr/bin",
      HOME: "/home/dev",
      TMPDIR: "/scratch",
      DATABASE_URL: "postgresql://caller.invalid/real",
      REDIS_URL: "redis://caller.invalid:6379",
      CUSTOMER_JWT_SECRET: "caller",
      MIGRATE_DATABASE_URL: "postgresql://caller.invalid/real",
      STRIPE_SECRET_KEY: "caller",
      NODE_ENV: "production",
      NODE_OPTIONS: "--require /caller.js",
      CI: "",
      [core.RUN_VARIABLE]: "caller",
    };

    commandWith(
      (_run, env) => {
        seen.push(env);
        return ENDED_WELL;
      },
      ["--package", PACKAGE],
      { env: caller }
    );

    const env = seen[0] ?? {};
    const fromCaller = Object.entries(caller).filter(([key, value]) => env[key] === value);
    expect(fromCaller.map(([key]) => key)).toEqual(["PATH", "TMPDIR"]);
    expect(Object.values(env).filter((value) => value?.includes("caller"))).toEqual([]);
    expect(env["CI"]).toBe("1");
    // Without a value Node asks the system for the home, and a credentials file is found there.
    expect(env["HOME"]).toBe(path.join(REPO_ROOT, "reports/mutation/home"));
    expect(new URL(env["DATABASE_URL"] ?? "").hostname).toBe("127.0.0.1");
    expect(new URL(env["REDIS_URL"] ?? "").hostname).toBe("127.0.0.1");
    expect(env["CUSTOMER_JWT_SECRET"]).toMatch(/^.{32,}$/);
  });

  it("exits 2 and starts nothing for a directory that is no workspace package", () => {
    const { code, output, runs } = command(["--package", "packages/core/nothing"], {});

    expect([code, runs.length]).toEqual([2, 0]);
    expect(output).toContain("packages/core/nothing is no workspace package");
  });

  it.each([
    ["apps/api", ["tests/unit/scripts/**", "tests/unit/saga/sagaContextInvariants.static.test.ts"]],
    [PACKAGE, []],
  ])("leaves out of the run of %s the tests listed for it", (packageDir, excluded) => {
    const { runs } = command(["--package", packageDir], {});

    expect(runs.map(({ excludedTests }) => excludedTests)).toEqual([excluded]);
  });

  it("exits 0 and prints the totals when mutants survive", () => {
    const { code, output, runs } = command(["--package", PACKAGE], {
      perTest: [makeMutant(), makeMutant({ id: "1", status: "Survived", replacement: "false" })],
    });

    expect([code, runs.map(({ analysis }) => analysis)]).toEqual([0, ["perTest"]]);
    expect(output).toContain("2 mutants: 1 Killed, 1 Survived");
  });

  it("prints the confirmed survivors and leaves the refuted one out of their count", () => {
    const [kept, refuted] = ["true", "false"].map((replacement, index) =>
      makeMutant({ id: String(index), status: "Survived", killedBy: [], replacement })
    ) as [ReportMutant, ReportMutant];

    const { code, output, runs } = command(["--package", PACKAGE, "--confirm"], {
      perTest: [kept, refuted],
      off: [kept, { ...refuted, status: "Killed" }],
    });

    expect([code, runs.map(({ analysis }) => analysis)]).toEqual([0, ["perTest", "off"]]);
    expect(output).toContain("1 of 2 survivors confirmed");
    expect(output).toContain(`confirmed: ${SOURCE}:4:7-4:12 ConditionalExpression -> true`);
    expect(output).toContain(`refuted: ${SOURCE}:4:7-4:12 ConditionalExpression -> false`);
  });

  it("prints each test that covers a mutant and kills none", () => {
    const { output } = command(["--package", PACKAGE], {
      perTest: [makeMutant({ coveredBy: ["t1", "t2"] })],
    });

    expect(output).toContain("1 tests cover a mutant and kill none");
    expect(output).toContain(`idle: ${PACKAGE}/tests/one.test.ts: one > only runs`);
  });

  it.each([
    ["an unknown flag", ["--package", "packages/core/accounts", "--all"]],
    ["no package", []],
    ["a report elsewhere in the tree", ["--package", "packages/core/accounts", "--out", "a.json"]],
  ])("exits 2 and starts nothing for %s", (_case, flags) => {
    const { code, output, runs } = commandWith(() => ENDED_WELL, flags);

    expect([code, runs.length]).toEqual([2, 0]);
    expect(output).not.toContain("more than once");
    expect(output).toContain("usage:");
  });

  it.each([
    ["a mistyped glob", ["--mutate", `${SOURCE},${PACKAGE}/src/Nothing*.ts`], "src/Nothing*.ts"],
    ["a file it never mutates", ["--mutate", `${PACKAGE}/src/index.ts`], "src/index.ts"],
    ["a path with brackets", ["--mutate", "apps/client/app/[locale]/page.tsx"], "[locale]"],
    ["a package with no src", ["--package", "apps/client"], "apps/client/src/"],
    ["a directory", ["--mutate", `${PACKAGE}/src`], `${PACKAGE}/src`],
  ])(
    "exits 2 and starts nothing for %s, which would read as a clean result",
    (_case, flags, named) => {
      const { code, output, runs } = commandWith(
        () => ENDED_WELL,
        flags.includes("--package") ? flags : ["--package", PACKAGE, ...flags]
      );

      expect([code, runs.length]).toEqual([2, 0]);
      expect(output).toContain(named);
      expect(output).toContain("matches no file to mutate");
    }
  );

  it("exits 3 when every mutant was left out, so nothing was measured either", () => {
    const { code, output } = command(["--package", PACKAGE], {
      perTest: [makeMutant({ status: "Ignored", coveredBy: [], killedBy: [] })],
    });

    expect(code).toBe(3);
    expect(output).toContain("1 Ignored");
    expect(output).toContain("--static");
  });

  it("does not offer --static to a run that had it", () => {
    const { code, output } = command(["--package", PACKAGE, "--static"], {
      perTest: [makeMutant({ status: "Ignored", coveredBy: [], killedBy: [] })],
    });

    expect(code).toBe(3);
    expect(output).not.toContain("--static");
  });

  it("exits 0 when one mutant ran beside the ones left out", () => {
    const { code, output } = command(["--package", PACKAGE], {
      perTest: [makeMutant(), makeMutant({ id: "1", status: "Ignored", replacement: "false" })],
    });

    expect(code).toBe(0);
    expect(output).toContain("2 mutants: 1 Ignored, 1 Killed");
  });

  it("escapes the control characters of the report's path it refuses", () => {
    const file = path.join(scratch, "a\u001b[31m.json");
    writeFileSync(file, "kept");

    const { code, output } = commandWith(() => ENDED_WELL, ["--package", PACKAGE, "--out", file]);

    expect(code).toBe(2);
    expect(output).not.toContain("\u001b");
  });

  it("gives the run a home that exists, so a test that writes there does not fail for its lack", () => {
    const home = path.join(REPO_ROOT, "reports/mutation/home");
    rmSync(home, { recursive: true, force: true });
    const seen: boolean[] = [];

    commandWith((_run, env) => {
      seen.push(env["HOME"] === home && existsSync(home));
      return ENDED_WELL;
    });

    expect(seen).toEqual([true]);
  });

  it("exits 3 when Stryker made no mutant, so nothing was measured", () => {
    const { code, output } = command(["--package", PACKAGE], { perTest: [] });

    expect(code).toBe(3);
    expect(output).toContain("no mutant");
    expect(output).not.toContain("kill none");
  });

  it("takes a range, a wildcard and an exclusion of files that exist", () => {
    const globs = `${SOURCE}:1-9,${PACKAGE}/src/Restore*.ts,!${PACKAGE}/src/None.ts`;

    const { runs } = command(["--package", PACKAGE, "--mutate", globs], {});

    expect(runs.map(({ mutate }) => mutate)).toEqual([globs.split(",")]);
  });

  it("exits 3 and starts nothing when an entry of the tests left out matches no file", () => {
    const exclusions = [{ packageDir: PACKAGE, pattern: "tests/gone/**", reason: "gone" }];

    const { code, output, runs } = commandWith(() => ENDED_WELL, undefined, { exclusions });

    expect([code, runs.length]).toEqual([3, 0]);
    expect(output).toContain(`${PACKAGE}/tests/gone/** matches no file`);
  });

  it.each([1, 2, 3, 7])("exits 1 and names the code when Stryker ends with %i", (status) => {
    const { code, output } = commandWith(() => ({ status, signal: null }));

    expect(code).toBe(1);
    expect(output).toContain(`exit ${status}`);
  });

  it("runs only the survivors again to confirm", () => {
    const { runs } = command(["--package", PACKAGE, "--confirm"], {
      perTest: [makeMutant({ status: "Survived", killedBy: [] })],
    });

    expect(runs.map(({ mutate }) => mutate)).toEqual([null, [`${SOURCE}:4:6-4:11`]]);
  });

  it("exits 3 and confirms nothing when the second run also chose its tests by coverage", () => {
    const survivor = makeMutant({ status: "Survived", killedBy: [] });

    const { code, output } = commandWith(
      (run) => {
        writeFileSync(run.report, makeReport([survivor]));
        return ENDED_WELL;
      },
      ["--package", PACKAGE, "--confirm"]
    );

    expect(code).toBe(3);
    expect(output).toContain("1 Survived");
    expect(output).not.toContain("survivors confirmed");
  });

  it("runs once and exits 0 when no mutant survives to be confirmed", () => {
    const { code, output, runs } = command(["--package", PACKAGE, "--confirm"], {
      perTest: [makeMutant()],
    });

    expect([code, runs.map(({ analysis }) => analysis)]).toEqual([0, ["perTest"]]);
    expect(output).not.toContain("confirmed");
  });

  it("exits 3 and names the signal when one ends Stryker", () => {
    const { code, output } = commandWith(() => ({ status: null, signal: "SIGKILL" }));

    expect(code).toBe(3);
    expect(output).toContain("SIGKILL");
  });

  it("exits 3 when Stryker cannot start", () => {
    const { code, output } = commandWith(() => ({
      status: null,
      signal: null,
      error: new Error("spawn ENOENT"),
    }));

    expect(code).toBe(3);
    expect(output).toContain("could not start: spawn ENOENT");
  });

  it("exits 3 when the report cannot be read as one", () => {
    const { code, output } = commandWith((run) => {
      writeFileSync(run.report, "{");
      return ENDED_WELL;
    });

    expect(code).toBe(3);
    expect(output).toContain("not JSON");
  });

  it.each(["report.json", "report.confirm.json"])(
    "exits 2, starts nothing and keeps %s when it stands outside the tree",
    (name) => {
      const file = path.join(scratch, name);
      writeFileSync(file, "kept");

      const { code, output, runs } = commandWith(() => ENDED_WELL);

      expect([code, runs.length, readFileSync(file, "utf8")]).toEqual([2, 0, "kept"]);
      expect(output).toContain(`${file} exists`);
    }
  );

  it("exits 3 when an earlier report cannot be removed", () => {
    mkdirSync(inTree(), { recursive: true });

    const { code, runs } = commandWith(() => ENDED_WELL, ["--package", PACKAGE, "--out", inTree()]);

    expect([code, runs.length]).toEqual([3, 0]);
  });

  it("fails when the second run does and keeps the first run's totals", () => {
    const survivor = makeMutant({ status: "Survived", killedBy: [] });

    const { code, output } = commandWith(
      (run) => {
        if (run.analysis === "off") return { status: 7, signal: null };
        writeFileSync(run.report, makeReport([survivor]));
        return ENDED_WELL;
      },
      ["--package", PACKAGE, "--confirm"]
    );

    expect(code).toBe(1);
    expect(output).toContain("1 Survived");
    expect(output).not.toContain("confirmed");
  });

  it("reads no report an earlier run left in the tree, and leaves none beside its own", () => {
    const earlier = [".json", ".confirm.json"].map((ending) => `${inTree()}${ending}`);
    mkdirSync(path.dirname(inTree()), { recursive: true });
    for (const file of earlier) writeFileSync(file, makeReport([makeMutant()]));

    const { code, output } = commandWith(
      () => ENDED_WELL,
      ["--package", PACKAGE, "--out", earlier[0] ?? ""]
    );

    expect([code, earlier.filter((file) => existsSync(file))]).toEqual([3, []]);
    expect(output).not.toContain("1 Killed");
  });
});
