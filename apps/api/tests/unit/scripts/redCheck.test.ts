/**
 * @file redCheck.test.ts
 * @description Pins `scripts/testing/red-check.mjs` (`pnpm check:red`), the command that runs the
 *   five gates the clock can turn red (`audit`, `holds`, `watchlist`, `dedupe`, `window`), prints
 *   one line each and a summary, and exits 0 when every gate is green, 1 when at least one is red,
 *   3 when none is red and at least one could not be measured or, under `--remind`, a GitHub call
 *   failed or a listing was refused, and 2 on a usage error, which runs no gate. A gate is GREEN
 *   only on its own evidence: a clean report, a complete document, or the line the gate prints
 *   when it passes. A local run writes the state file under the main checkout's `.claude/state/`;
 *   `--remind` keeps one issue per red gate and closes the issue of a gate that is green again.
 *
 *   Every case but two drives the command as a process over a scratch tree of its own: a copy of
 *   the command and of every module it imports, read from the files themselves, beside doubles of
 *   the three node gates, committed in a git repository the case builds, so the command finds its
 *   gates where it finds the real ones, beside itself. `PATH` is a directory of the case's own
 *   alone: links to `node` and `git`, and doubles of `pnpm` and `gh`, so no case can reach the real
 *   `pnpm`. The clock is `--instant`, and `TMPDIR` names a directory the case watches. Every double
 *   logs its arguments and working directory. The two cases about a gate's bounds call the
 *   command's gate reader in process with bounds of their own. No case reads the network, the
 *   clock, the real registry or the repository's own state file.
 * @layer infrastructure
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scriptBeside } from "./scriptBeside.test-helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = findMonorepoRoot(HERE);
const TESTING = path.join(REPO_ROOT, "scripts", "testing");
const COMMAND = path.join(TESTING, "red-check.mjs");
/** The function the command's own git calls run through, which drops the variables of another repository. */
const { gitEnvironment: withoutForeignGit } = (await import(
  path.join(TESTING, "lib/git-environment.mjs")
)) as { gitEnvironment: (environment?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv };

/** The bounds a gate runs within. */
interface Limits {
  readonly timeoutMs: number;
  readonly maxBuffer: number;
}

/** A gate the command reads by its exit code and its pass line. */
interface ExitCodeGate {
  readonly name: string;
  readonly file: string;
  readonly args: readonly string[];
  readonly pass: RegExp;
}

interface Reading {
  readonly gate: string;
  readonly verdict: string;
  readonly detail: string;
}

interface RedCheckModule {
  readonly GATE_LIMITS: Limits;
  readonly readExitCodeGate: (gate: ExitCodeGate, limits?: Limits) => Reading;
}

/** The command's reader of a gate by its exit code, called in process with bounds of a case's own. */
const { GATE_LIMITS, readExitCodeGate } = (await import(COMMAND)) as RedCheckModule;

/** What `pnpm audit --audit-level moderate --json` printed for a lockfile holding `minimist@1.2.5`. */
const RECORDED_AUDIT = readFileSync(
  path.join(HERE, "fixtures/audit-report-with-an-advisory.json"),
  "utf8"
);
const NOW = "2026-12-05T10:00:00.000Z";
const TODAY = "2026-12-05";
const DAY_MS = 24 * 60 * 60 * 1000;
const STATE = ".claude/state/dependency-window.json";
const HISTORY = "scripts/testing/dependency-window-history";
const LABEL = "clock-gate-red";
const USAGE = [
  "usage: node scripts/testing/red-check.mjs [--state <path>] [--instant <iso>]",
  "       node scripts/testing/red-check.mjs --remind [--instant <iso>]",
  "       node scripts/testing/red-check.mjs --gate <name> [--instant <iso>]",
];
const PULLS_CALL = Object.freeze([
  "api",
  "repos/{owner}/{repo}/pulls?state=open&per_page=100",
  "--jq",
  "map({number, author: .user.login})",
]);
const ISSUES_CALL = Object.freeze([
  "api",
  `repos/{owner}/{repo}/issues?labels=${LABEL}&state=all&per_page=100`,
]);
const OPEN_ISSUES_CALL = Object.freeze([
  "issue",
  "list",
  "--label",
  LABEL,
  "--state",
  "open",
  "--json",
  "number,title",
  "--limit",
  "100",
]);
const LABEL_CALL = Object.freeze([
  "label",
  "create",
  LABEL,
  "--color",
  "b60205",
  "--description",
  "A clock-driven gate that red-check.mjs found red",
  "--force",
]);
/** A token the environment carries under `--remind`, which no line, argument or issue may hold. */
const TOKEN = "red-check-suite-sentinel-value";
/** The lines the watchlist and the window gate print when they pass. */
const WATCHLIST_PASS = "maturity-watchlist: 12 entries, all valid";
const WINDOW_PASS = "dependency-window-gate: PASS";

/** How a double ends: what it prints, then its exit code or the signal it sends itself. */
interface Reply {
  readonly stdout?: string;
  readonly stderr?: string;
  readonly exit?: number;
  readonly signal?: "SIGKILL";
}

interface HoldsReply extends Reply {
  /** The `--json` document the double writes; `null` writes none. */
  readonly document: Readonly<Record<string, unknown>> | null;
}

interface Gates {
  readonly audit: Reply;
  readonly holds: HoldsReply;
  readonly watchlist: Reply;
  readonly dedupe: Reply;
  readonly window: Reply;
}

interface GhReply {
  /** The leading arguments of the calls this reply answers. */
  readonly match: readonly string[];
  readonly reply: Reply;
}

interface Lag {
  readonly name: string;
  readonly installed: string;
  readonly target: string;
  readonly state: string;
  readonly maturedAt: string;
  readonly days: number;
  readonly heldBy: string | null;
}

interface OldestLag {
  readonly name: string;
  readonly maturedAt: string;
}

interface State {
  readonly version: number;
  readonly measuredAt: string;
  readonly head: string;
  readonly onMain: boolean;
  readonly red: readonly string[];
  readonly unmeasured: readonly string[];
  readonly lastWindow: string | null;
  readonly held: number | null;
  readonly oldestLag: OldestLag | null;
  readonly dependabot: { readonly open: readonly number[] } | { readonly unread: string };
}

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunOptions {
  readonly environment?: NodeJS.ProcessEnv;
  /** The checkout whose copy of the command runs. */
  readonly root?: string;
  /** The directory the command is started in. */
  readonly cwd?: string;
}

interface Call {
  readonly program: string;
  readonly args: readonly string[];
}

const daysTo = (maturedAt: string): number =>
  Math.floor((Date.parse(NOW) - Date.parse(maturedAt)) / DAY_MS);

/** A lag as the holds gate writes it, its keys in the document's order. */
const makeLag = (overrides: Partial<Lag> = {}): Lag => {
  const fields = {
    name: "knip",
    installed: "6.48.0",
    target: "6.49.0",
    state: "within-budget",
    maturedAt: "2026-12-04T08:00:00.000Z",
    heldBy: null,
    ...overrides,
  };
  return {
    name: fields.name,
    installed: fields.installed,
    target: fields.target,
    state: fields.state,
    maturedAt: fields.maturedAt,
    days: overrides.days ?? daysTo(fields.maturedAt),
    heldBy: fields.heldBy,
  };
};

/** A package of the measurement that is no lag. */
const PRETTIER = { name: "prettier", installed: "3.10.1", target: "3.10.1", state: "at-latest" };

const makeHoldsDocument = (
  overrides: Readonly<Record<string, unknown>> = {}
): Readonly<Record<string, unknown>> => ({
  version: 1,
  instant: NOW,
  complete: true,
  packages: [makeLag(), PRETTIER],
  ...overrides,
});

/** The advisory of the recorded report, with fields replaced. */
const makeAdvisory = (
  overrides: Readonly<Record<string, unknown>> = {}
): Readonly<Record<string, unknown>> => ({
  findings: [
    {
      version: "1.2.5",
      paths: [".>minimist"],
      dev: false,
      optional: false,
      bundled: false,
    },
  ],
  id: 1097678,
  title: "Prototype Pollution in minimist",
  module_name: "minimist",
  vulnerable_versions: ">=1.0.0 <1.2.6",
  patched_versions: ">=1.2.6",
  severity: "critical",
  cwe: "CWE-1321",
  github_advisory_id: "GHSA-xvch-5gv4-984h",
  url: "https://github.com/advisories/GHSA-xvch-5gv4-984h",
  ...overrides,
});

/** An audit report as pnpm prints it, clean unless `advisories` says otherwise. */
const makeAuditReport = (advisories: Readonly<Record<string, unknown>> = {}): string =>
  JSON.stringify({
    advisories,
    metadata: {
      vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0 },
      dependencies: 1,
      devDependencies: 0,
      optionalDependencies: 0,
      totalDependencies: 1,
    },
  });

const makeGates = (overrides: Partial<Gates> = {}): Gates => ({
  audit: { stdout: makeAuditReport(), exit: 0 },
  holds: { document: makeHoldsDocument(), exit: 0 },
  watchlist: { stdout: `${WATCHLIST_PASS}\n`, exit: 0 },
  dedupe: { exit: 0 },
  window: { stdout: `${WINDOW_PASS}\n`, exit: 0 },
  ...overrides,
});

const makeState = (overrides: Partial<State> = {}): State => ({
  version: 1,
  measuredAt: NOW,
  head: "",
  onMain: true,
  red: [],
  unmeasured: [],
  lastWindow: null,
  held: 0,
  oldestLag: { name: "knip", maturedAt: "2026-12-04T08:00:00.000Z" },
  dependabot: { open: [] },
  ...overrides,
});

const stateText = (state: State): string => `${JSON.stringify(state, null, 2)}\n`;

/** An open pull request as the listing keeps it: its number and its author's login. */
interface Pull {
  readonly number: number;
  readonly author: string | null;
}

const makePull = (overrides: Partial<Pull> = {}): Pull => ({
  number: 1050,
  author: "dependabot[bot]",
  ...overrides,
});

/** The file a name resolves to through the suite's own `PATH`, its links followed. */
const onPath = (name: string): string => {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    if (directory === "") continue;
    try {
      return realpathSync(path.join(directory, name));
    } catch (error) {
      const absent =
        error instanceof Error &&
        "code" in error &&
        (error.code === "ENOENT" || error.code === "ENOTDIR");
      if (!absent) throw error;
    }
  }
  throw new Error(`${name} is not on the suite's PATH`);
};
const GIT = onPath("git");

let scratch = "";
let tree = "";
let bin = "";
let tmpRoot = "";
let gatesLog = "";
let ghLog = "";
let cacheLog = "";
/** The cache directory the command's own environment names, which no gate may be handed. */
let callerCache = "";

/** The environment of the suite's own git calls and of the command's: no host configuration. */
const isolatedGit = (): NodeJS.ProcessEnv => ({
  ...withoutForeignGit(process.env),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
});

const gitIn = (directory: string, ...args: readonly string[]): string =>
  execFileSync("git", args, { cwd: directory, env: isolatedGit(), encoding: "utf8" });

const git = (...args: readonly string[]): string => gitIn(tree, ...args);

/** Commits everything in `directory` as one commit, with no author of the host's. */
const commitAll = (directory: string): void => {
  gitIn(directory, "add", "--all");
  gitIn(
    directory,
    "-c",
    "user.email=red-check@example.test",
    "-c",
    "user.name=Red check",
    "commit",
    "--quiet",
    "-m",
    "tree"
  );
};

const write = (file: string, text: string): void => {
  const full = path.join(tree, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
};

/** The statements a double ends with: what it prints, then its exit code or its own signal. */
const ending = (reply: Reply): string[] => [
  `process.stdout.write(${JSON.stringify(reply.stdout ?? "")});`,
  `process.stderr.write(${JSON.stringify(reply.stderr ?? "")});`,
  reply.signal === undefined
    ? `process.exitCode = ${String(reply.exit ?? 0)};`
    : `process.kill(process.pid, ${JSON.stringify(reply.signal)});`,
];

/** The statement that logs a call: the program, its arguments and its working directory. */
const logCall = (log: string, program: string): string =>
  `appendFileSync(${JSON.stringify(log)}, JSON.stringify({ program: ${JSON.stringify(program)}, args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");`;

/** A node gate of the case's own, written where the command finds the real one. */
const nodeGate = (program: string, reply: Reply, extra: readonly string[] = []): string =>
  [
    'import { appendFileSync, writeFileSync } from "node:fs";',
    logCall(gatesLog, program),
    "const args = process.argv.slice(2);",
    ...extra,
    ...ending(reply),
    "",
  ].join("\n");

/** The holds gate's double: it writes its document with `wx`, so a path that exists fails it. */
const holdsGate = (reply: HoldsReply): string =>
  nodeGate(
    "holds-gate.mjs",
    reply,
    reply.document === null
      ? []
      : [
          `writeFileSync(args[args.indexOf("--json") + 1] ?? "", ${JSON.stringify(`${JSON.stringify(reply.document, null, 2)}\n`)}, { flag: "wx" });`,
        ]
  );

/** An executable on `PATH`: it logs each call and answers by its leading arguments. */
const executable = (
  program: string,
  log: string,
  replies: readonly GhReply[],
  extra: readonly string[] = []
): string =>
  [
    `#!${process.execPath}`,
    'const { appendFileSync } = require("node:fs");',
    logCall(log, program),
    "const args = process.argv.slice(2);",
    ...extra,
    `const replies = ${JSON.stringify(replies)};`,
    "const found = replies.find(({ match }) => match.every((word, index) => args[index] === word));",
    "const reply = found === undefined ? { exit: 64 } : found.reply;",
    'process.stdout.write(reply.stdout ?? "");',
    'process.stderr.write(reply.stderr ?? "");',
    "if (reply.signal === undefined) process.exitCode = reply.exit ?? 0;",
    "else process.kill(process.pid, reply.signal);",
    "",
  ].join("\n");

/**
 * The cache directory a `dedupe` call was handed as pnpm's default, the one its `cacheDir` setting
 * named under each of its two names, and the names the first held when the call started.
 */
interface DedupeCache {
  readonly cache: string;
  readonly setting: string | null;
  readonly upper: string | null;
  readonly held: readonly string[];
}

/**
 * What the `pnpm` double does on `dedupe` beside answering: it logs the cache directory its
 * environment names, as the default and as the setting, with what that directory holds and, when
 * it `fills` it, leaves a file there, as a resolution leaves the metadata it fetched.
 */
const logDedupeCache = (fills: boolean): string[] => [
  'const { readdirSync, writeFileSync } = require("node:fs");',
  'const cache = process.env.XDG_CACHE_HOME ?? "";',
  "const setting = process.env.pnpm_config_cache_dir ?? null;",
  "const upper = process.env.PNPM_CONFIG_CACHE_DIR ?? null;",
  'if (args[0] === "dedupe") {',
  `  appendFileSync(${JSON.stringify(cacheLog)}, JSON.stringify({ cache, setting, upper, held: readdirSync(cache) }) + "\\n");`,
  ...(fills ? ['  writeFileSync(require("node:path").join(cache, "metadata"), "");'] : []),
  "}",
];

/** The cache directories the `dedupe` calls of the case were handed, in order. */
const dedupeCaches = (): DedupeCache[] =>
  logOf(cacheLog)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as DedupeCache);

const writeGh = (replies: readonly GhReply[]): void => {
  writeFileSync(path.join(bin, "gh"), executable("gh", ghLog, replies), { mode: 0o755 });
};

interface Planted {
  readonly rows?: readonly string[];
  readonly pulls?: Reply;
  /** A directory to hold the repository, outside the tree, so its common directory is not `.git`. */
  readonly store?: string;
  /** Whether the `pnpm` double leaves a file in the cache directory of `dedupe`; it does unless `false`. */
  readonly fillsCache?: boolean;
  /** Statements the `pnpm` double runs on `dedupe` after that, with `cache` naming the directory. */
  readonly onDedupe?: readonly string[];
}

/**
 * Builds the scratch tree: the command and the modules it reaches, the gates' doubles and the
 * history's rows, committed, with `origin/main` at that commit; `pnpm` and `gh` doubles in the
 * case's `PATH`.
 * @returns The commit `HEAD` names.
 */
const plant = (gates: Gates = makeGates(), planted: Planted = {}): string => {
  const { rows = [], pulls = { stdout: "[]" }, store, fillsCache = true, onDedupe = [] } = planted;
  scriptBeside({
    repoRoot: REPO_ROOT,
    script: COMMAND,
    into: tree,
    beside: {
      "scripts/testing/holds-gate.mjs": holdsGate(gates.holds),
      "scripts/testing/maturity-watchlist.mjs": nodeGate("maturity-watchlist.mjs", gates.watchlist),
      "scripts/testing/dependency-window-gate.mjs": nodeGate(
        "dependency-window-gate.mjs",
        gates.window
      ),
    },
  });
  for (const row of rows) write(`${HISTORY}/${row}`, "{}\n");
  writeFileSync(
    path.join(bin, "pnpm"),
    executable(
      "pnpm",
      gatesLog,
      [
        { match: ["audit"], reply: gates.audit },
        { match: ["dedupe"], reply: gates.dedupe },
      ],
      [
        ...logDedupeCache(fillsCache),
        ...(onDedupe.length === 0 ? [] : ['if (args[0] === "dedupe") {', ...onDedupe, "}"]),
      ]
    ),
    { mode: 0o755 }
  );
  writeGh([{ match: PULLS_CALL, reply: pulls }]);
  git(
    "init",
    "--quiet",
    "--initial-branch=main",
    ...(store === undefined ? [] : [`--separate-git-dir=${store}`])
  );
  commitAll(tree);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git("rev-parse", "HEAD").trim();
};

const run = (args: readonly string[] = [], options: RunOptions = {}): Run => {
  const { environment = {}, root = tree, cwd = root } = options;
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts/testing/red-check.mjs"), "--instant", NOW, ...args],
    {
      cwd,
      encoding: "utf8",
      env: {
        ...isolatedGit(),
        PATH: bin,
        TMPDIR: tmpRoot,
        XDG_CACHE_HOME: callerCache,
        pnpm_config_cache_dir: callerCache,
        PNPM_CONFIG_CACHE_DIR: callerCache,
        FITNESS_BASE_REF: "",
        ...environment,
      },
    }
  );
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
};

const lines = (...texts: readonly string[]): string => texts.map((text) => `${text}\n`).join("");

/** A log's text, or none when nothing was logged. */
const logOf = (log: string): string => {
  try {
    return readFileSync(log, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  }
};

const logged = (calls: readonly Call[], cwd = tree): string =>
  lines(...calls.map((call) => JSON.stringify({ ...call, cwd })));

/** The path the holds gate's double was handed with `--json`. */
const holdsPath = (): string => /"--json","([^"]+)"/.exec(logOf(gatesLog))?.[1] ?? "";

/** The five gates' calls, in the order the command runs them. */
const gateCalls = (): Call[] => [
  { program: "pnpm", args: ["audit", "--audit-level", "moderate", "--json"] },
  { program: "holds-gate.mjs", args: ["--json", holdsPath()] },
  { program: "maturity-watchlist.mjs", args: ["--check"] },
  { program: "pnpm", args: ["dedupe", "--check", "--loglevel=error"] },
  { program: "dependency-window-gate.mjs", args: [] },
];

const gateLine = (gate: string, verdict: string, detail: string): string =>
  `${gate}\t${verdict}\t${detail}`;

/** What the command says of a dedupe run that left nothing in the cache directory it was handed. */
const NOTHING_CACHED =
  "pnpm left nothing in the cache directory it was handed, so it read another cache";

const GREEN = Object.freeze({
  audit: gateLine("audit", "GREEN", "exit 0: no advisory at moderate or above"),
  holds: gateLine("holds", "GREEN", "exit 0: 1 lag, 0 held"),
  watchlist: gateLine("watchlist", "GREEN", `exit 0: ${WATCHLIST_PASS}`),
  dedupe: gateLine("dedupe", "GREEN", "exit 0"),
  window: gateLine("window", "GREEN", `exit 0: ${WINDOW_PASS}`),
});

const summary = (
  red: readonly string[],
  unmeasured: readonly string[],
  head: string,
  onMain = true
): string =>
  `red-check: red: ${red.join(", ") || "none"}; unmeasured: ${unmeasured.join(", ") || "none"}; measured ${NOW} on ${head}${onMain ? "" : " (not origin/main)"}`;

const statePath = (): string => path.join(tree, STATE);

const wroteState = (file = statePath()): string => `red-check: wrote the state file ${file}`;

const remindEnvironment = (): NodeJS.ProcessEnv => ({ GH_TOKEN: TOKEN });

/** The gh calls a run made. */
const ghCalls = (): string => logOf(ghLog);

/** The issues of the label as `gh issue list --json number,title` answers. */
const openIssues = (...issues: readonly { readonly number: number; readonly title: string }[]) =>
  JSON.stringify(issues);

/** The variables git reads as local to one repository. */
const localGitVariables = (): string[] =>
  gitIn(tree, "rev-parse", "--local-env-vars")
    .split("\n")
    .filter((line) => line !== "");

/** The first line that holds text of what node prints when its script does not exist. */
const nodeMissingLine = (file: string): string =>
  spawnSync(process.execPath, [file], { encoding: "utf8" })
    .stderr.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "red-check-")));
  tree = path.join(scratch, "tree");
  bin = path.join(scratch, "bin");
  tmpRoot = path.join(scratch, "tmp");
  gatesLog = path.join(scratch, "gates.log");
  ghLog = path.join(scratch, "gh.log");
  cacheLog = path.join(scratch, "cache.log");
  callerCache = path.join(scratch, "caller-cache");
  mkdirSync(tree);
  mkdirSync(bin);
  mkdirSync(tmpRoot);
  mkdirSync(callerCache);
  symlinkSync(process.execPath, path.join(bin, "node"));
  symlinkSync(GIT, path.join(bin, "git"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("the five gates and the exit code", () => {
  it("prints one line per gate, in order, and exits 0 when all five are green", () => {
    const head = plant();

    const result = run();

    expect(result).toStrictEqual({
      status: 0,
      stdout: lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary([], [], head)
      ),
      stderr: lines(wroteState()),
    });
    expect(logOf(gatesLog)).toBe(logged(gateCalls()));
    expect(path.dirname(path.dirname(holdsPath()))).toBe(tmpRoot);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it("exits 1 and names the gate when one is red", () => {
    const head = plant(makeGates({ audit: { stdout: RECORDED_AUDIT, exit: 1 } }));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      lines(
        gateLine("audit", "RED", "exit 1: 1 advisory: minimist GHSA-xvch-5gv4-984h (critical)"),
        GREEN.holds,
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary(["audit"], [], head)
      )
    );
  });

  it("exits 3 when none is red and one could not be measured", () => {
    const head = plant(makeGates({ window: { exit: 3 } }));

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        GREEN.dedupe,
        gateLine("window", "UNMEASURED", "exit 3"),
        summary([], ["window"], head)
      )
    );
  });

  it("exits 1 when one is red and another unmeasured, naming both", () => {
    const head = plant(
      makeGates({
        dedupe: {
          stdout: "ERR_PNPM_DEDUPE_CHECK_ISSUES  Dedupe --check found changes to the lockfile\n",
          exit: 1,
        },
        window: { exit: 3 },
      })
    );

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        gateLine("dedupe", "RED", "exit 1: ERR_PNPM_DEDUPE_CHECK_ISSUES"),
        gateLine("window", "UNMEASURED", "exit 3"),
        summary(["dedupe"], ["window"], head)
      )
    );
  });

  it("hands dedupe an empty cache directory made for the run, never the caller's, and removes it with what dedupe left there", () => {
    plant();

    const result = run();

    const caches = dedupeCaches();
    const handed = caches[0]?.cache ?? "";
    expect(result.status).toBe(0);
    expect(caches).toStrictEqual([{ cache: handed, setting: handed, upper: handed, held: [] }]);
    expect(path.dirname(handed)).toBe(tmpRoot);
    expect(path.basename(handed).startsWith("red-check-dedupe-")).toBe(true);
    expect(readdirSync(callerCache)).toStrictEqual([]);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it.each<[string, Reply, string]>([
    ["exits 0", { exit: 0 }, "exit 0"],
    [
      "fails with its check error",
      {
        stdout: "ERR_PNPM_DEDUPE_CHECK_ISSUES  Dedupe --check found changes to the lockfile\n",
        exit: 1,
      },
      "exit 1",
    ],
  ])(
    "reads dedupe as unmeasured when pnpm %s and leaves nothing in the cache directory it was handed",
    (_label, dedupe, end) => {
      const head = plant(makeGates({ dedupe }), { fillsCache: false });

      const result = run();

      expect(result.status).toBe(3);
      expect(result.stdout).toBe(
        lines(
          GREEN.audit,
          GREEN.holds,
          GREEN.watchlist,
          gateLine("dedupe", "UNMEASURED", `${end}: ${NOTHING_CACHED}`),
          GREEN.window,
          summary([], ["dedupe"], head)
        )
      );
    }
  );

  it.each<[string, Reply, number]>([
    [
      "is red",
      {
        stdout: "ERR_PNPM_DEDUPE_CHECK_ISSUES  Dedupe --check found changes to the lockfile\n",
        exit: 1,
      },
      1,
    ],
    ["fails without its check error", { stderr: " ERR_PNPM_META_FETCH_FAIL  503\n", exit: 1 }, 3],
    ["is killed", { signal: "SIGKILL" }, 3],
  ])("removes the cache directory when dedupe %s", (_label, dedupe, status) => {
    plant(makeGates({ dedupe }));

    const result = run();

    expect(result.status).toBe(status);
    expect(dedupeCaches().map((entry) => entry.held)).toStrictEqual([[]]);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it("removes the cache directory when pnpm cannot be started", () => {
    plant();
    rmSync(path.join(bin, "pnpm"));

    const result = run();

    expect(result.status).toBe(3);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it("exits 3 and judges no gate when the cache directory cannot be made", () => {
    plant();
    write(
      "scripts/testing/maturity-watchlist.mjs",
      nodeGate("maturity-watchlist.mjs", makeGates().watchlist, [
        'const { rmSync } = await import("node:fs");',
        `rmSync(${JSON.stringify(tmpRoot)}, { recursive: true, force: true });`,
        `writeFileSync(${JSON.stringify(tmpRoot)}, "");`,
      ])
    );

    const result = run();

    expect(result).toStrictEqual({
      status: 3,
      stdout: "",
      stderr: lines(
        `red-check: the run failed, so no gate is judged: ENOTDIR: not a directory, mkdtemp '${tmpRoot}/red-check-dedupe-XXXXXX'`
      ),
    });
    expect(logOf(gatesLog).includes('"dedupe"')).toBe(false);
    expect(readdirSync(tree).includes(".claude")).toBe(false);
  });

  it("removes no file outside the cache directory through a link dedupe left in it", () => {
    const outside = path.join(scratch, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep"), "");
    plant(makeGates(), {
      onDedupe: [
        '  const { mkdirSync, symlinkSync } = require("node:fs");',
        '  const { join } = require("node:path");',
        '  mkdirSync(join(cache, "nested"));',
        `  symlinkSync(${JSON.stringify(outside)}, join(cache, "nested", "link"));`,
        `  symlinkSync(${JSON.stringify(path.join(outside, "keep"))}, join(cache, "file-link"));`,
      ],
    });

    const result = run();

    expect(result.status).toBe(0);
    expect(readdirSync(outside)).toStrictEqual(["keep"]);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it("reads dedupe as unmeasured when its cache directory is gone after the run", () => {
    plant(makeGates(), {
      onDedupe: ['  require("node:fs").rmSync(cache, { recursive: true, force: true });'],
    });

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout.split("\n")[3]).toBe(
      gateLine("dedupe", "UNMEASURED", `exit 0: ${NOTHING_CACHED}`)
    );
  });

  it("reads dedupe as unmeasured, and removes nothing outside, when a link stands where its cache directory was", () => {
    const outside = path.join(scratch, "outside");
    mkdirSync(outside);
    writeFileSync(path.join(outside, "keep"), "");
    plant(makeGates(), {
      onDedupe: [
        '  const { rmSync, symlinkSync } = require("node:fs");',
        "  rmSync(cache, { recursive: true, force: true });",
        `  symlinkSync(${JSON.stringify(outside)}, cache);`,
      ],
    });

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout.split("\n")[3]).toBe(
      gateLine("dedupe", "UNMEASURED", `exit 0: ${NOTHING_CACHED}`)
    );
    expect(readdirSync(outside)).toStrictEqual(["keep"]);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it("marks the summary (not origin/main) when HEAD is not the local origin/main", () => {
    const head = plant();
    git("update-ref", "-d", "refs/remotes/origin/main");

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").at(-2)).toBe(summary([], [], head, false));
  });

  it("refuses a flag it does not name, and runs no gate", () => {
    plant();

    const result = run(["--skip", "holds"]);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines("red-check: --skip is not a flag of this command", ...USAGE),
    });
    expect(logOf(gatesLog)).toBe("");
  });

  it("refuses --state beside --remind, and runs no gate", () => {
    plant();

    const result = run(["--remind", "--state", path.join(scratch, "state.json")]);

    expect(result).toStrictEqual({
      status: 2,
      stdout: "",
      stderr: lines(
        "red-check: --state belongs to a local run: --remind writes no state file",
        ...USAGE
      ),
    });
    expect(logOf(gatesLog)).toBe("");
  });
});

describe("a gate that could not be measured", () => {
  it("reads the holds gate as unmeasured when it exits 1 with no complete document", () => {
    const head = plant(
      makeGates({ holds: { document: makeHoldsDocument({ complete: false }), exit: 1 } })
    );

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        gateLine(
          "holds",
          "UNMEASURED",
          "exit 1: its document is incomplete (complete: false, not true), so the measurement is not whole and the lags it misses cannot be judged"
        ),
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary([], ["holds"], head)
      )
    );
  });

  it("reads the holds gate as red, naming each undocumented lag, when it exits 1 with a complete document", () => {
    const undocumented = makeLag({
      name: "eslint",
      installed: "9.39.5",
      target: "10.16.0",
      state: "undocumented",
      maturedAt: "2026-10-01T10:00:00.000Z",
    });
    const head = plant(
      makeGates({
        holds: { document: makeHoldsDocument({ packages: [undocumented, PRETTIER] }), exit: 1 },
      })
    );

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        gateLine("holds", "RED", "exit 1: undocumented past the budget: eslint"),
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary(["holds"], [], head)
      )
    );
  });

  it("reads the holds gate as unmeasured when it ends with another code beside a complete document", () => {
    const head = plant(makeGates({ holds: { document: makeHoldsDocument(), exit: 2 } }));

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        gateLine("holds", "UNMEASURED", "exit 2"),
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary([], ["holds"], head)
      )
    );
  });

  it("reads the holds gate as unmeasured when its document holds a package in a state the holds gate never writes", () => {
    const head = plant(
      makeGates({
        holds: {
          document: makeHoldsDocument({ packages: [makeLag({ state: "UNDOCUMENTED" }), PRETTIER] }),
          exit: 0,
        },
      })
    );

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout.split("\n")[1]).toBe(
      gateLine(
        "holds",
        "UNMEASURED",
        "exit 0: its document is not the holds gate's document: knip is in no state the holds gate writes"
      )
    );
    expect(result.stdout.split("\n").at(-2)).toBe(summary([], ["holds"], head));
  });

  it("reads the holds gate as unmeasured, and writes no held count, when a lag's name is no npm package name", () => {
    const head = plant(
      makeGates({
        holds: {
          document: makeHoldsDocument({ packages: [makeLag({ name: "../outside" }), PRETTIER] }),
          exit: 0,
        },
      })
    );

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout.split("\n")[1]).toBe(
      gateLine(
        "holds",
        "UNMEASURED",
        "exit 0: its document names the lag ../outside, which is no npm package name"
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, unmeasured: ["holds"], held: null, oldestLag: null }))
    );
  });

  it("reads dedupe as unmeasured when it fails without its check error", () => {
    const head = plant(
      makeGates({
        dedupe: {
          stderr:
            " ERR_PNPM_META_FETCH_FAIL  GET https://registry.npmjs.org/knip: Service Unavailable - 503\n",
          exit: 1,
        },
      })
    );

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        gateLine("dedupe", "UNMEASURED", "exit 1: no ERR_PNPM_DEDUPE_CHECK_ISSUES in its output"),
        GREEN.window,
        summary([], ["dedupe"], head)
      )
    );
  });

  it("reads dedupe as unmeasured when it is killed", () => {
    const head = plant(makeGates({ dedupe: { signal: "SIGKILL" } }));

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        gateLine("dedupe", "UNMEASURED", "killed by SIGKILL"),
        GREEN.window,
        summary([], ["dedupe"], head)
      )
    );
  });

  it("reads the audit and dedupe as unmeasured when pnpm cannot be started", () => {
    const head = plant();
    rmSync(path.join(bin, "pnpm"));

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        gateLine("audit", "UNMEASURED", "could not be started (ENOENT)"),
        GREEN.holds,
        GREEN.watchlist,
        gateLine("dedupe", "UNMEASURED", "could not be started (ENOENT)"),
        GREEN.window,
        summary([], ["audit", "dedupe"], head)
      )
    );
  });

  it("reads the holds gate missing, the watchlist killed and a silent audit as unmeasured, never green", () => {
    const head = plant(makeGates({ audit: { exit: 0 }, watchlist: { signal: "SIGKILL" } }));
    rmSync(path.join(tree, "scripts/testing/holds-gate.mjs"));

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        gateLine("audit", "UNMEASURED", "exit 0: stdout is not JSON"),
        gateLine("holds", "UNMEASURED", "exit 1: no document"),
        gateLine("watchlist", "UNMEASURED", "killed by SIGKILL"),
        GREEN.dedupe,
        GREEN.window,
        summary([], ["audit", "holds", "watchlist"], head)
      )
    );
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it("reads a node gate that exits 0 and prints nothing as unmeasured, never green", () => {
    const head = plant(makeGates({ watchlist: { exit: 0 }, window: { exit: 0 } }));

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        gateLine("watchlist", "UNMEASURED", "exit 0: no pass line on stdout"),
        GREEN.dedupe,
        gateLine("window", "UNMEASURED", "exit 0: no pass line on stdout"),
        summary([], ["watchlist", "window"], head)
      )
    );
  });

  it("reads a pass line only whole, and only on stdout", () => {
    const head = plant(
      makeGates({
        watchlist: {
          stdout: `${WATCHLIST_PASS} (cached)\n`,
          stderr: `${WATCHLIST_PASS}\n`,
          exit: 0,
        },
        window: { stdout: `note: ${WINDOW_PASS}\n${WINDOW_PASS}, or so\n`, exit: 0 },
      })
    );

    const result = run();

    expect(result.status).toBe(3);
    expect(result.stdout.split("\n").at(-2)).toBe(summary([], ["watchlist", "window"], head));
  });

  it("exits 3, never 1, when the run itself fails", () => {
    plant();
    const missing = path.join(scratch, "no-such-directory");

    const result = run([], { environment: { TMPDIR: missing } });

    expect(result).toStrictEqual({
      status: 3,
      stdout: "",
      stderr: lines(
        `red-check: the run failed, so no gate is judged: ENOENT: no such file or directory, mkdtemp '${missing}/red-check-holds-XXXXXX'`
      ),
    });
  });

  it("stops a gate that runs past its time and reads it as unmeasured", () => {
    const sleeper = path.join(scratch, "sleeper.mjs");
    writeFileSync(sleeper, "setTimeout(() => process.stdout.write('late'), 30_000);\n");
    const gate: ExitCodeGate = {
      name: "window",
      file: process.execPath,
      args: [sleeper],
      pass: /^never$/,
    };

    const reading = readExitCodeGate(gate, { timeoutMs: 200, maxBuffer: GATE_LIMITS.maxBuffer });

    expect(reading).toStrictEqual({
      gate: "window",
      verdict: "UNMEASURED",
      detail: "stopped after 0.2 s",
    });
    expect(GATE_LIMITS).toStrictEqual({ timeoutMs: 600_000, maxBuffer: 67_108_864 });
  });

  it("reads a gate that prints more than the command reads as unmeasured, saying so", () => {
    const talker = path.join(scratch, "talker.mjs");
    writeFileSync(talker, "process.stdout.write('x'.repeat(4096));\n");
    const gate: ExitCodeGate = {
      name: "watchlist",
      file: process.execPath,
      args: [talker],
      pass: /^never$/,
    };

    const reading = readExitCodeGate(gate, { timeoutMs: GATE_LIMITS.timeoutMs, maxBuffer: 1024 });

    expect(reading).toStrictEqual({
      gate: "watchlist",
      verdict: "UNMEASURED",
      detail: "printed more than 1024 bytes on one stream, more than the command reads (ENOBUFS)",
    });
  });
});

describe("what a line says", () => {
  it("prints the text of a report with its control characters escaped", () => {
    const advisory = makeAdvisory({
      module_name: "minimist\u001b[2J\nwindow\tGREEN\u2028\u202eneerg",
    });
    const head = plant(
      makeGates({ audit: { stdout: makeAuditReport({ 1097678: advisory }), exit: 1 } })
    );

    const result = run();

    expect(result.stdout.split("\n").slice(0, 1)).toStrictEqual([
      gateLine(
        "audit",
        "RED",
        "exit 1: 1 advisory: minimist\\u001b[2J\\u000awindow\\u0009GREEN\\u2028\\u202eneerg GHSA-xvch-5gv4-984h (critical)"
      ),
    ]);
    expect(result.stdout.split("\n").at(-2)).toBe(summary(["audit"], [], head));
  });

  it("names at most ten advisories, then how many more there are", () => {
    const advisories = Object.fromEntries(
      Array.from({ length: 12 }, (_unused, index) => {
        const number = String(index + 1).padStart(2, "0");
        return [
          String(1000 + index),
          makeAdvisory({ module_name: `m${number}`, github_advisory_id: `GHSA-${number}` }),
        ];
      })
    );
    plant(makeGates({ audit: { stdout: makeAuditReport(advisories), exit: 1 } }));

    const result = run();

    expect(result.stdout.split("\n")[0]).toBe(
      gateLine(
        "audit",
        "RED",
        `exit 1: 12 advisories: ${Array.from({ length: 10 }, (_unused, index) => {
          const number = String(index + 1).padStart(2, "0");
          return `m${number} GHSA-${number} (critical)`;
        }).join(", ")} and 2 more`
      )
    );
  });

  it("says why a gate read by its exit code is red: the first line it printed on stderr", () => {
    const watchlistLine =
      "maturity-watchlist: picomatch-ghsa: review final was due 2026-12-01, 4 days ago, and is not recorded";
    const windowLine =
      "dependency-window-gate: R3 the week opened 2026-12-01T00:00:00.000Z reached its deadline with knip due";
    const head = plant(
      makeGates({
        watchlist: { stderr: `\n${watchlistLine}\nsecond line\n`, exit: 1 },
        window: { stdout: "a line on stdout\n", stderr: `${windowLine}\n`, exit: 1 },
      })
    );

    const result = run();

    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        gateLine("watchlist", "RED", `exit 1: ${watchlistLine}`),
        GREEN.dedupe,
        gateLine("window", "RED", `exit 1: ${windowLine}`),
        summary(["watchlist", "window"], [], head)
      )
    );
  });

  it("reads a node gate whose file is missing as red, naming node's own first line", () => {
    const head = plant();
    const missing = path.join(tree, "scripts/testing/maturity-watchlist.mjs");
    rmSync(missing);

    const result = run();

    expect(result.stdout).toBe(
      lines(
        GREEN.audit,
        GREEN.holds,
        gateLine("watchlist", "RED", `exit 1: ${nodeMissingLine(missing)}`),
        GREEN.dedupe,
        GREEN.window,
        summary(["watchlist"], [], head)
      )
    );
  });
});

describe("where the command runs", () => {
  it("runs every gate and the pull request listing in the checkout's root, wherever it is started", () => {
    const head = plant();
    const elsewhere = path.join(scratch, "elsewhere");
    mkdirSync(elsewhere);

    const result = run([], { cwd: elsewhere });

    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").at(-2)).toBe(summary([], [], head));
    expect(logOf(gatesLog)).toBe(logged(gateCalls()));
    expect(ghCalls()).toBe(logged([{ program: "gh", args: [...PULLS_CALL] }]));
  });

  it("drops the variables that point git at another repository, for its own git and for every gate", () => {
    const foreign = path.join(scratch, "foreign");
    mkdirSync(foreign);
    writeFileSync(path.join(foreign, "README.md"), "another repository\n");
    gitIn(foreign, "init", "--quiet", "--initial-branch=main");
    commitAll(foreign);
    const head = plant();
    const environmentLog = path.join(scratch, "environment.log");
    write(
      "scripts/testing/dependency-window-gate.mjs",
      [
        'import { appendFileSync } from "node:fs";',
        `const local = ${JSON.stringify(localGitVariables())};`,
        `appendFileSync(${JSON.stringify(environmentLog)}, JSON.stringify(local.filter((name) => process.env[name] !== undefined)) + "\\n");`,
        `process.stdout.write(${JSON.stringify(`${WINDOW_PASS}\n`)});`,
        "",
      ].join("\n")
    );
    const foreignGit = path.join(foreign, ".git");

    const result = run([], {
      environment: {
        GIT_DIR: foreignGit,
        GIT_WORK_TREE: foreign,
        GIT_COMMON_DIR: foreignGit,
        GIT_INDEX_FILE: path.join(foreignGit, "index"),
      },
    });

    expect(result).toStrictEqual({
      status: 0,
      stdout: lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary([], [], head)
      ),
      stderr: lines(wroteState()),
    });
    expect(readFileSync(statePath(), "utf8")).toBe(stateText(makeState({ head })));
    expect(readdirSync(foreign).sort()).toStrictEqual([".git", "README.md"]);
    expect(logOf(environmentLog)).toBe("[]\n");
  });

  it("writes the state file under the root when git's common directory is not named .git", () => {
    const store = path.join(scratch, "store");
    const head = plant(makeGates(), { store });

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(lines(wroteState()));
    expect(readFileSync(statePath(), "utf8")).toBe(stateText(makeState({ head })));
    expect(readdirSync(scratch).includes(".claude")).toBe(false);
  });
});

describe("the state file of a local run", () => {
  it("writes the state file with the oldest lag no hold row names, the last window and Dependabot's open pull requests", () => {
    const lags = [
      makeLag({
        name: "autocannon",
        installed: "8.0.0",
        target: "9.0.0",
        maturedAt: "2026-11-13T09:12:44.000Z",
      }),
      makeLag({
        name: "eslint",
        installed: "9.39.5",
        target: "10.16.0",
        state: "held",
        maturedAt: "2026-08-02T10:00:00.000Z",
        heldBy: "`eslint`",
      }),
      makeLag(),
      makeLag({
        name: "vite",
        installed: "8.3.2",
        target: "8.4.0",
        maturedAt: "2026-10-01T10:00:00.000Z",
        heldBy: "`vite`",
      }),
    ];
    const pulls = [
      { number: 1054, author: "dependabot[bot]" },
      { number: 1080, author: "a-maintainer" },
      { number: 1050, author: "dependabot[bot]" },
    ];
    const head = plant(
      makeGates({
        holds: { document: makeHoldsDocument({ packages: [...lags, PRETTIER] }), exit: 0 },
      }),
      {
        rows: ["2026-12-01-window.json", "2026-12-03-window.json", "2026-12-03-window-2.json"],
        pulls: { stdout: JSON.stringify(pulls) },
      }
    );

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(lines(wroteState()));
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(
        makeState({
          head,
          lastWindow: "2026-12-03",
          held: 2,
          oldestLag: { name: "autocannon", maturedAt: "2026-11-13T09:12:44.000Z" },
          dependabot: { open: [1050, 1054] },
        })
      )
    );
    expect(ghCalls()).toBe(logged([{ program: "gh", args: [...PULLS_CALL] }]));
  });

  it("writes onMain false, the unmeasured gates, and no held count or oldest lag when the holds gate gives no complete document", () => {
    const head = plant(
      makeGates({ holds: { document: makeHoldsDocument({ complete: false }), exit: 1 } })
    );
    git("update-ref", "-d", "refs/remotes/origin/main");

    const result = run();

    expect(result.status).toBe(3);
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(
        makeState({ head, onMain: false, unmeasured: ["holds"], held: null, oldestLag: null })
      )
    );
  });

  it("reads the last window from the files named as rows alone", () => {
    const head = plant(makeGates(), {
      rows: ["2026-12-01-window.json", "2026-12-08-window-1.json", "2026-12-09-notes.json"],
    });

    const result = run();

    expect(result.status).toBe(0);
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, lastWindow: "2026-12-01" }))
    );
  });

  it("names a history it cannot read on stderr, writes no last window, and keeps its exit code", () => {
    write(HISTORY, "a file where the history's directory stands\n");
    const head = plant();

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(
      lines(
        `red-check: ${HISTORY} could not be read as a directory (ENOTDIR): the state file reads lastWindow null`,
        wroteState()
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(stateText(makeState({ head })));
  });

  it("writes dependabot unread, and keeps its exit code, when the listing fails", () => {
    const head = plant(makeGates({ window: { exit: 1 } }), {
      pulls: {
        stderr:
          "HTTP 502: Bad Gateway (https://api.github.com/repos/{owner}/{repo}/pulls)\nsecond line\n",
        exit: 1,
      },
    });

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      lines(
        "red-check: the open pull requests could not be listed (HTTP 502: Bad Gateway (https://api.github.com/repos/{owner}/{repo}/pulls)): the state file reads dependabot unread",
        wroteState()
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, red: ["window"], dependabot: { unread: "gh-failed" } }))
    );
  });

  it("writes dependabot unread when the listing fills its page", () => {
    const page = Array.from({ length: 100 }, (_unused, index) => ({
      number: 1001 + index,
      author: "dependabot[bot]",
    }));
    const head = plant(makeGates(), { pulls: { stdout: JSON.stringify(page) } });

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(
      lines(
        "red-check: the open pull requests fill the page of 100, so an open pull request could lie past it: the state file reads dependabot unread",
        wroteState()
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, dependabot: { unread: "full-page" } }))
    );
  });

  it("writes dependabot unread when the listing is not JSON", () => {
    const head = plant(makeGates(), { pulls: { stdout: "<html>rate limited</html>" } });

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(
      lines(
        "red-check: the open pull requests are not JSON: the state file reads dependabot unread",
        wroteState()
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, dependabot: { unread: "not-json" } }))
    );
  });

  it.each<[string, () => string, string, string]>([
    ["is no list", () => JSON.stringify(makePull()), "are no list", "not-a-list"],
    [
      "holds an entry with no number",
      () => JSON.stringify([makePull(), makePull({ number: 0 })]),
      "hold an entry with no number",
      "no-number",
    ],
    [
      "holds an entry whose author is no login",
      () => JSON.stringify([makePull(), { ...makePull({ number: 1054 }), author: 42 }]),
      "hold an entry whose author is no login",
      "no-author",
    ],
  ])("writes dependabot unread, naming why, when the listing %s", (_label, listing, why, word) => {
    const head = plant(makeGates(), { pulls: { stdout: listing() } });

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(
      lines(
        `red-check: the open pull requests ${why}: the state file reads dependabot unread`,
        wroteState()
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, dependabot: { unread: word } }))
    );
  });

  it("writes the state file whole in the main checkout's state directory from a linked worktree, replacing what stood there", () => {
    const head = plant();
    const linked = path.join(scratch, "linked");
    git("worktree", "add", "--quiet", "--detach", linked);
    const outside = path.join(scratch, "outside.json");
    writeFileSync(outside, "outside\n");
    mkdirSync(path.dirname(statePath()), { recursive: true });
    symlinkSync(outside, statePath());

    const result = run([], { root: linked });

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(lines(wroteState()));
    expect(readFileSync(statePath(), "utf8")).toBe(stateText(makeState({ head })));
    expect(readFileSync(outside, "utf8")).toBe("outside\n");
    expect(readdirSync(path.dirname(statePath()))).toStrictEqual(["dependency-window.json"]);
    expect(readdirSync(linked).includes(".claude")).toBe(false);
    expect(logOf(gatesLog)).toBe(logged(gateCalls(), linked));
  });
});

describe("--remind", () => {
  /** The body of the issue the reminder opens for a gate that is red at `head`. */
  const issueBody = (head: string, gate: string, detail: string, reproduce: string): string =>
    [
      `The clock-driven gate \`${gate}\` is red on ${TODAY} at ${head.slice(0, 7)}: ${detail}`,
      "",
      `Reproduce it on a checkout of \`main\` with \`${reproduce}\`; \`pnpm check:red\` runs the five clock-driven gates.`,
      "",
      "Opened by `node scripts/testing/red-check.mjs --remind`. A run of it that finds the gate still red comments here, once a day at most, and the first run that finds the gate green closes this issue.",
    ].join("\n");

  it("writes no state under --remind", () => {
    plant();
    writeGh([{ match: OPEN_ISSUES_CALL, reply: { stdout: openIssues() } }]);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result.status).toBe(0);
    expect(readdirSync(tree).includes(".claude")).toBe(false);
    expect(ghCalls()).toBe(logged([{ program: "gh", args: [...OPEN_ISSUES_CALL] }]));
  });

  it("opens one issue per red gate through the reminder", () => {
    const advisory = makeAdvisory({ module_name: "@platform-team/escalate``x\u001b[2J" });
    const head = plant(
      makeGates({
        audit: { stdout: makeAuditReport({ 1097678: advisory }), exit: 1 },
        window: { exit: 1 },
      })
    );
    writeGh([
      { match: ISSUES_CALL, reply: { stdout: "[]" } },
      { match: ["label"], reply: {} },
      { match: ["issue", "create"], reply: {} },
      { match: OPEN_ISSUES_CALL, reply: { stdout: openIssues() } },
    ]);
    const auditDetail =
      "audit: exit 1: 1 advisory: @platform-team/escalate``x\\u001b[2J GHSA-xvch-5gv4-984h (critical)";
    const body = (gate: string, detail: string, reproduce: string): string =>
      issueBody(head, gate, detail, reproduce);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result.status).toBe(1);
    expect(result.stdout.split("\n").slice(5)).toStrictEqual([
      "remind: open: Clock-driven gate red: audit",
      "remind: open: Clock-driven gate red: window",
      summary(["audit", "window"], [], head),
      "",
    ]);
    expect(ghCalls()).toBe(
      logged([
        { program: "gh", args: [...ISSUES_CALL] },
        { program: "gh", args: [...LABEL_CALL] },
        {
          program: "gh",
          args: [
            "issue",
            "create",
            "--title",
            "Clock-driven gate red: audit",
            "--body",
            body(
              "audit",
              `\`\`\` ${auditDetail} \`\`\``,
              "pnpm audit --audit-level moderate --json"
            ),
            "--label",
            LABEL,
          ],
        },
        {
          program: "gh",
          args: [
            "issue",
            "create",
            "--title",
            "Clock-driven gate red: window",
            "--body",
            body("window", "` window: exit 1 `", "node scripts/testing/dependency-window-gate.mjs"),
            "--label",
            LABEL,
          ],
        },
        { program: "gh", args: [...OPEN_ISSUES_CALL] },
      ])
    );
    expect(`${result.stdout}${result.stderr}${ghCalls()}`.includes(TOKEN)).toBe(false);
  });

  it("tells, in the issue of a red dedupe, how to reproduce it on a cache directory of its own", () => {
    const head = plant(
      makeGates({
        dedupe: {
          stdout: "ERR_PNPM_DEDUPE_CHECK_ISSUES  Dedupe --check found changes to the lockfile\n",
          exit: 1,
        },
      })
    );
    writeGh([
      { match: ISSUES_CALL, reply: { stdout: "[]" } },
      { match: ["label"], reply: {} },
      { match: ["issue", "create"], reply: {} },
      { match: OPEN_ISSUES_CALL, reply: { stdout: openIssues() } },
    ]);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result.status).toBe(1);
    expect(ghCalls()).toBe(
      logged([
        { program: "gh", args: [...ISSUES_CALL] },
        { program: "gh", args: [...LABEL_CALL] },
        {
          program: "gh",
          args: [
            "issue",
            "create",
            "--title",
            "Clock-driven gate red: dedupe",
            "--body",
            issueBody(
              head,
              "dedupe",
              "` dedupe: exit 1: ERR_PNPM_DEDUPE_CHECK_ISSUES `",
              'c="$(mktemp -d)"; XDG_CACHE_HOME="$c" pnpm_config_cache_dir="$c" PNPM_CONFIG_CACHE_DIR="$c" pnpm dedupe --check; rm -rf "$c"'
            ),
            "--label",
            LABEL,
          ],
        },
        { program: "gh", args: [...OPEN_ISSUES_CALL] },
      ])
    );
  });

  it("comments on the open issue of a gate still red, with the day and the detail", () => {
    const head = plant(makeGates({ window: { exit: 1 } }));
    const comments = [
      "api",
      "repos/{owner}/{repo}/issues/50/comments?since=2026-12-05T00:00:00Z&per_page=100",
    ];
    writeGh([
      {
        match: ISSUES_CALL,
        reply: {
          stdout: JSON.stringify([
            {
              number: 50,
              title: "Clock-driven gate red: window",
              state: "open",
              created_at: "2026-12-01T06:00:00Z",
            },
          ]),
        },
      },
      { match: comments, reply: { stdout: "[]" } },
      { match: ["issue", "comment"], reply: {} },
      {
        match: OPEN_ISSUES_CALL,
        reply: { stdout: openIssues({ number: 50, title: "Clock-driven gate red: window" }) },
      },
    ]);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result.status).toBe(1);
    expect(ghCalls()).toBe(
      logged([
        { program: "gh", args: [...ISSUES_CALL] },
        { program: "gh", args: comments },
        {
          program: "gh",
          args: ["issue", "comment", "50", "--body", `Still red on ${TODAY}: \` window: exit 1 \``],
        },
        { program: "gh", args: [...OPEN_ISSUES_CALL] },
      ])
    );
    expect(result.stdout.split("\n").at(-2)).toBe(summary(["window"], [], head));
  });

  it("closes the open issue of a gate that is green again", () => {
    const head = plant();
    writeGh([
      {
        match: OPEN_ISSUES_CALL,
        reply: {
          stdout: openIssues(
            { number: 31, title: "Clock-driven gate red: holds" },
            { number: 32, title: "Clock-driven gate red: holds, by hand" },
            { number: 33, title: "Dependabot waits seven days" }
          ),
        },
      },
      { match: ["issue", "close"], reply: {} },
    ]);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result.status).toBe(0);
    expect(result.stdout.split("\n").slice(5)).toStrictEqual([
      "remind: close #31: Clock-driven gate red: holds",
      summary([], [], head),
      "",
    ]);
    expect(ghCalls()).toBe(
      logged([
        { program: "gh", args: [...OPEN_ISSUES_CALL] },
        {
          program: "gh",
          args: ["issue", "close", "31", "--comment", `Green on ${TODAY} at ${head.slice(0, 7)}`],
        },
      ])
    );
  });

  it("leaves the issue of an unmeasured gate open and uncommented", () => {
    const head = plant(makeGates({ watchlist: { exit: 2 } }));
    writeGh([
      {
        match: OPEN_ISSUES_CALL,
        reply: { stdout: openIssues({ number: 40, title: "Clock-driven gate red: watchlist" }) },
      },
    ]);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result.status).toBe(3);
    expect(result.stdout.split("\n").slice(5)).toStrictEqual([
      "remind: leave #40: Clock-driven gate red: watchlist (UNMEASURED)",
      summary([], ["watchlist"], head),
      "",
    ]);
    expect(ghCalls()).toBe(logged([{ program: "gh", args: [...OPEN_ISSUES_CALL] }]));
  });

  it("refuses a full page of open issues", () => {
    const head = plant();
    const page = Array.from({ length: 100 }, (_unused, index) => ({
      number: 101 + index,
      title: "Clock-driven gate red: holds",
    }));
    writeGh([
      { match: OPEN_ISSUES_CALL, reply: { stdout: openIssues(...page) } },
      { match: ["issue", "close"], reply: {} },
    ]);

    const result = run(["--remind"], { environment: remindEnvironment() });

    expect(result).toStrictEqual({
      status: 3,
      stdout: lines(
        GREEN.audit,
        GREEN.holds,
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary([], [], head)
      ),
      stderr: lines(
        `red-check: the open ${LABEL} issues fill the page of 100, so none is closed: an issue past it could be one whose gate is green`
      ),
    });
    expect(ghCalls()).toBe(logged([{ program: "gh", args: [...OPEN_ISSUES_CALL] }]));
  });

  it("runs every gh call of --remind in the checkout's root, wherever it is started", () => {
    const head = plant(makeGates({ window: { exit: 1 } }));
    writeGh([
      { match: ISSUES_CALL, reply: { stdout: "[]" } },
      { match: ["label"], reply: {} },
      { match: ["issue", "create"], reply: {} },
      { match: OPEN_ISSUES_CALL, reply: { stdout: openIssues() } },
    ]);
    const elsewhere = path.join(scratch, "elsewhere");
    mkdirSync(elsewhere);

    const result = run(["--remind"], { environment: remindEnvironment(), cwd: elsewhere });

    expect(result.stdout.split("\n").at(-2)).toBe(summary(["window"], [], head));
    expect(
      ghCalls()
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => /"cwd":("[^"]*")/.exec(line)?.[1])
    ).toStrictEqual(Array.from({ length: 4 }, () => JSON.stringify(tree)));
  });
});

describe("--gate", () => {
  it("runs the named gate alone, on a cache directory of its own, and writes no state", () => {
    const head = plant();

    const result = run(["--gate", "dedupe"]);

    expect(result).toStrictEqual({
      status: 0,
      stdout: lines(GREEN.dedupe, summary([], [], head)),
      stderr: "",
    });
    expect(logOf(gatesLog)).toBe(
      logged([{ program: "pnpm", args: ["dedupe", "--check", "--loglevel=error"] }])
    );
    expect(dedupeCaches().map((entry) => path.dirname(entry.cache))).toStrictEqual([tmpRoot]);
    expect(ghCalls()).toBe("");
    expect(readdirSync(tree).includes(".claude")).toBe(false);
    expect(readdirSync(tmpRoot)).toStrictEqual([]);
  });

  it.each<[string, Planted, Reply, number, string]>([
    [
      "is red",
      {},
      {
        stdout: "ERR_PNPM_DEDUPE_CHECK_ISSUES  Dedupe --check found changes to the lockfile\n",
        exit: 1,
      },
      1,
      gateLine("dedupe", "RED", "exit 1: ERR_PNPM_DEDUPE_CHECK_ISSUES"),
    ],
    [
      "read another cache",
      { fillsCache: false },
      { exit: 0 },
      3,
      gateLine("dedupe", "UNMEASURED", `exit 0: ${NOTHING_CACHED}`),
    ],
  ])("exits by the one gate it runs when that gate %s", (_label, planted, dedupe, status, line) => {
    const head = plant(makeGates({ dedupe }), planted);

    const result = run(["--gate", "dedupe"]);

    const red = status === 1 ? ["dedupe"] : [];
    const unmeasured = status === 3 ? ["dedupe"] : [];
    expect(result).toStrictEqual({
      status,
      stdout: lines(line, summary(red, unmeasured, head)),
      stderr: "",
    });
  });

  it.each<[string, readonly string[], string]>([
    [
      "a name that is no gate",
      ["--gate", "lint"],
      "red-check: --gate lint names no gate: one of audit, holds, watchlist, dedupe, window",
    ],
    [
      "--gate beside --remind",
      ["--remind", "--gate", "dedupe"],
      "red-check: --gate runs one gate alone, beside neither --remind nor --state",
    ],
    [
      "--gate beside --state",
      ["--gate", "dedupe", "--state", "state.json"],
      "red-check: --gate runs one gate alone, beside neither --remind nor --state",
    ],
  ])("refuses %s, and runs no gate", (_label, args, problem) => {
    plant();

    const result = run(args);

    expect(result).toStrictEqual({ status: 2, stdout: "", stderr: lines(problem, ...USAGE) });
    expect(logOf(gatesLog)).toBe("");
  });
});

describe("the scheduled workflow", () => {
  /** The trimmed lines of `.github/workflows/clock-gates.yml`. */
  const workflowLines = (): string[] =>
    readFileSync(path.join(REPO_ROOT, ".github/workflows/clock-gates.yml"), "utf8")
      .split("\n")
      .map((line) => line.trim());

  it("the workflow has one branch for 0, one for 1 and a default, and retries exit 3 alone", () => {
    const workflow = workflowLines();
    const body = workflow.slice(
      workflow.indexOf('case "$status" in') + 1,
      workflow.indexOf("esac")
    );
    const branches = body.flatMap((line) => /^(\d+|\*)\)/.exec(line)?.[1] ?? []);
    const retries = workflow.filter(
      (line) => /\$status"? -eq \d+/.test(line) && !line.includes("attempt")
    );

    expect(workflow).toContain("node scripts/testing/red-check.mjs --remind || status=$?");
    expect(branches).toStrictEqual(["0", "1", "*"]);
    expect(retries).toStrictEqual(['[ "$status" -eq 3 ] || break']);
  });

  it("asks for no permission but reading the tree and the pull requests and writing issues", () => {
    const workflow = workflowLines();
    const at = workflow.indexOf("permissions:");
    const granted = workflow.slice(at + 1, workflow.indexOf("", at));

    expect(workflow.filter((line) => line === "permissions:")).toHaveLength(1);
    expect(granted).toStrictEqual(["contents: read", "issues: write", "pull-requests: read"]);
    expect(workflow.filter((line) => line.startsWith("pull_request"))).toStrictEqual([]);
  });

  /** The text of `.github/workflows/clock-gates.yml`, as it is. */
  const workflowText = (): string =>
    readFileSync(path.join(REPO_ROOT, ".github/workflows/clock-gates.yml"), "utf8");

  /** The body of each `run: |` block scalar, its indentation removed. */
  const runBodies = (): string[] => {
    const all = workflowText().split("\n");
    const bodies: string[] = [];
    all.forEach((line, at) => {
      const opened = /^(\s*)(?:- )?run: \|$/.exec(line);
      if (opened?.[1] === undefined) return;
      const body: string[] = [];
      for (const next of all.slice(at + 1)) {
        if (next.trim() !== "" && next.length - next.trimStart().length <= opened[1].length) break;
        body.push(next);
      }
      const indent = Math.min(
        ...body
          .filter((text) => text.trim() !== "")
          .map((text) => text.length - text.trimStart().length)
      );
      bodies.push(body.map((text) => text.slice(indent)).join("\n"));
    });
    return bodies;
  };

  it("names no secret but the job's own token", () => {
    const secrets = [...workflowText().matchAll(/secrets\s*(?:\.\s*(\w+)|\[)/g)].map(
      (match) => match[1] ?? "an index"
    );

    expect(secrets).toStrictEqual(["GITHUB_TOKEN"]);
  });

  it("holds no expression inside a run body, so no text of an event reaches the shell", () => {
    const bodies = runBodies();

    expect(bodies).toHaveLength(1);
    expect(bodies.filter((body) => body.includes("${{"))).toStrictEqual([]);
  });

  it("bounds the job at three attempts of five gates at their limit, waits and setup included", () => {
    const workflow = workflowLines();
    const timeout = workflow.find((line) => line.startsWith("timeout-minutes:"));
    const gateMinutes = GATE_LIMITS.timeoutMs / 60_000;

    expect(timeout).toBe("timeout-minutes: 165");
    expect(3 * 5 * gateMinutes + 1.5 + 10).toBeLessThanOrEqual(165);
    expect(workflow).toContain(
      "# 3 attempts × 5 gates × 10 minutes = 150, + 1.5 of waits + 10 of checkout and install,"
    );
    expect(workflow).toContain("# rounded up: 165.");
  });

  it.each<[string, readonly number[], number, readonly string[]]>([
    ["0", [0], 0, []],
    ["1", [1], 1, []],
    ["2", [2], 2, []],
    ["3, 3 and 3", [3, 3, 3], 3, ["30", "60"]],
    ["3 then 0", [3, 0], 0, ["30"]],
    ["3 then 1", [3, 1], 1, ["30"]],
  ])(
    "ends the step as the red check's attempts %s say, waiting only between attempts of 3",
    (_label, codes, status, waits) => {
      const stubs = path.join(scratch, "stubs");
      mkdirSync(stubs);
      const codesFile = path.join(scratch, "codes");
      const calls = path.join(scratch, "node-calls");
      const sleeps = path.join(scratch, "sleeps");
      writeFileSync(codesFile, lines(...codes.map(String)));
      writeFileSync(
        path.join(stubs, "node"),
        [
          "#!/bin/sh",
          `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}`,
          `code=$(head -n 1 ${JSON.stringify(codesFile)})`,
          `tail -n +2 ${JSON.stringify(codesFile)} > ${JSON.stringify(`${codesFile}.next`)}`,
          `mv ${JSON.stringify(`${codesFile}.next`)} ${JSON.stringify(codesFile)}`,
          'exit "$code"',
          "",
        ].join("\n"),
        { mode: 0o755 }
      );
      writeFileSync(
        path.join(stubs, "sleep"),
        `#!/bin/sh\nprintf '%s\\n' "$1" >> ${JSON.stringify(sleeps)}\n`,
        { mode: 0o755 }
      );

      // No startup file: one that moves PATH would put the real node ahead of the stub.
      const result = spawnSync("bash", ["--norc", "--noprofile", "-c", runBodies()[0] ?? ""], {
        cwd: scratch,
        encoding: "utf8",
        env: { PATH: `${stubs}:/usr/bin:/bin`, HOME: scratch },
      });

      expect(result.status).toBe(status);
      expect(logOf(calls)).toBe(
        lines(...codes.map(() => "scripts/testing/red-check.mjs --remind"))
      );
      expect(logOf(sleeps)).toBe(lines(...waits));
      expect(result.stdout.includes("::error title=Clock-driven gate red::")).toBe(status === 1);
      expect(result.stdout.includes("::error title=Clock-driven gates could not measure::")).toBe(
        status === 2 || status === 3
      );
    }
  );
});
