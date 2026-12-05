/**
 * @file redCheck.test.ts
 * @description Pins `scripts/testing/red-check.mjs` (`pnpm check:red`), the command that runs the
 *   five gates the clock can turn red (`audit`, `holds`, `watchlist`, `dedupe`, `window`), prints
 *   one line each and a summary, and exits 0 when all are green, 1 when one is red, 3 when none is
 *   red and one could not be measured. A local run writes the state file the turn-start hook reads,
 *   in the main checkout's `.claude/state/`; `--remind` keeps one issue per red gate and closes the
 *   issue of a gate that is green again.
 *
 *   Every case drives the command as a process over a scratch tree of its own: a copy of the command
 *   and of the modules it imports, beside doubles of the three node gates, committed in a git
 *   repository the case builds, so the command finds its gates where it finds the real ones, beside
 *   itself. `pnpm` and `gh` are doubles of the case's own on `PATH`, the clock is `--instant`, and
 *   `TMPDIR` names a directory the case watches. Every double logs its arguments and working
 *   directory. No case reads the network, the clock, the real registry or the repository's own
 *   state file.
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

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = findMonorepoRoot(HERE);
const TESTING = path.join(REPO_ROOT, "scripts", "testing");
/** The function the command's own git calls run through, which drops the variables of another repository. */
const { gitEnvironment: withoutForeignGit } = (await import(
  path.join(TESTING, "lib/git-environment.mjs")
)) as { gitEnvironment: (environment?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv };
/** The command and every module it imports, copied into each scratch tree. */
const COPIED = Object.freeze([
  "red-check.mjs",
  "lib/audit-report.mjs",
  "lib/git-environment.mjs",
  "lib/issue-reminder.mjs",
]);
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
  "A clock-driven gate that a scheduled run of red-check.mjs found red",
  "--force",
]);
/** A token the environment carries under `--remind`, which no line, argument or issue may hold. */
const TOKEN = "red-check-suite-sentinel-value";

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

const daysTo = (maturedAt: string): number =>
  Math.floor((Date.parse(NOW) - Date.parse(maturedAt)) / DAY_MS);

const makeLag = (overrides: Partial<Lag> = {}): Lag => {
  const lag = {
    name: "knip",
    installed: "6.48.0",
    target: "6.49.0",
    state: "within-budget",
    maturedAt: "2026-12-04T08:00:00.000Z",
    heldBy: null,
    ...overrides,
  };
  return { ...lag, days: overrides.days ?? daysTo(lag.maturedAt) };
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
  watchlist: { stdout: "maturity-watchlist: 12 entries, all valid\n", exit: 0 },
  dedupe: { exit: 0 },
  window: { stdout: "dependency-window-gate: PASS\n", exit: 0 },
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

let scratch = "";
let tree = "";
let bin = "";
let tmpRoot = "";
let gatesLog = "";
let ghLog = "";

/** The environment of the suite's own git calls and of the command's: no host configuration. */
const isolatedGit = (): NodeJS.ProcessEnv => ({
  ...withoutForeignGit(process.env),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
});

const git = (...args: readonly string[]): string =>
  execFileSync("git", args, { cwd: tree, env: isolatedGit(), encoding: "utf8" });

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
const executable = (program: string, log: string, replies: readonly GhReply[]): string =>
  [
    `#!${process.execPath}`,
    'const { appendFileSync } = require("node:fs");',
    logCall(log, program),
    "const args = process.argv.slice(2);",
    `const replies = ${JSON.stringify(replies)};`,
    "const found = replies.find(({ match }) => match.every((word, index) => args[index] === word));",
    "const reply = found === undefined ? { exit: 64 } : found.reply;",
    'process.stdout.write(reply.stdout ?? "");',
    'process.stderr.write(reply.stderr ?? "");',
    "process.exitCode = reply.exit ?? 0;",
    "",
  ].join("\n");

const writeGh = (replies: readonly GhReply[]): void => {
  writeFileSync(path.join(bin, "gh"), executable("gh", ghLog, replies), { mode: 0o755 });
};

/**
 * Builds the scratch tree: the command, its modules and the gates' doubles, committed, with
 * `origin/main` at that commit; `pnpm` and `gh` doubles on the case's `PATH`.
 * @returns The commit `HEAD` names.
 */
const plant = (
  gates: Gates = makeGates(),
  rows: readonly string[] = [],
  pulls: Reply = { stdout: "[]" }
): string => {
  for (const file of COPIED) {
    write(path.join("scripts/testing", file), readFileSync(path.join(TESTING, file), "utf8"));
  }
  write("scripts/testing/holds-gate.mjs", holdsGate(gates.holds));
  write(
    "scripts/testing/maturity-watchlist.mjs",
    nodeGate("maturity-watchlist.mjs", gates.watchlist)
  );
  write(
    "scripts/testing/dependency-window-gate.mjs",
    nodeGate("dependency-window-gate.mjs", gates.window)
  );
  for (const row of rows) write(`${HISTORY}/${row}`, "{}\n");
  writeFileSync(
    path.join(bin, "pnpm"),
    executable("pnpm", gatesLog, [
      { match: ["audit"], reply: gates.audit },
      { match: ["dedupe"], reply: gates.dedupe },
    ]),
    { mode: 0o755 }
  );
  writeGh([{ match: PULLS_CALL, reply: pulls }]);
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git(
    "-c",
    "user.email=red-check@example.test",
    "-c",
    "user.name=Red check",
    "commit",
    "--quiet",
    "-m",
    "tree"
  );
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return git("rev-parse", "HEAD").trim();
};

const run = (
  args: readonly string[] = [],
  environment: NodeJS.ProcessEnv = {},
  root = tree
): Run => {
  const result = spawnSync(
    process.execPath,
    [path.join(root, "scripts/testing/red-check.mjs"), "--instant", NOW, ...args],
    {
      cwd: root,
      encoding: "utf8",
      env: {
        ...isolatedGit(),
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        TMPDIR: tmpRoot,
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

const logged = (
  calls: readonly { readonly program: string; readonly args: readonly string[] }[],
  cwd = tree
): string => lines(...calls.map((call) => JSON.stringify({ ...call, cwd })));

/** The path the holds gate's double was handed with `--json`. */
const holdsPath = (): string => /"--json","([^"]+)"/.exec(logOf(gatesLog))?.[1] ?? "";

/** The five gates' calls, in the order the command runs them. */
const gateCalls = (): { readonly program: string; readonly args: readonly string[] }[] => [
  { program: "pnpm", args: ["audit", "--audit-level", "moderate", "--json"] },
  { program: "holds-gate.mjs", args: ["--json", holdsPath()] },
  { program: "maturity-watchlist.mjs", args: ["--check"] },
  { program: "pnpm", args: ["dedupe", "--check", "--loglevel=error"] },
  { program: "dependency-window-gate.mjs", args: [] },
];

const gateLine = (gate: string, verdict: string, detail: string): string =>
  `${gate}\t${verdict}\t${detail}`;

const GREEN = Object.freeze({
  audit: gateLine("audit", "GREEN", "exit 0: no advisory at moderate or above"),
  holds: gateLine("holds", "GREEN", "exit 0: 1 lag, 0 held"),
  watchlist: gateLine("watchlist", "GREEN", "exit 0"),
  dedupe: gateLine("dedupe", "GREEN", "exit 0"),
  window: gateLine("window", "GREEN", "exit 0"),
});

const summary = (
  red: readonly string[],
  unmeasured: readonly string[],
  head: string,
  onMain = true
): string =>
  `red-check: red: ${red.join(", ") || "none"}; unmeasured: ${unmeasured.join(", ") || "none"}; measured ${NOW} on ${head}${onMain ? "" : " (not origin/main)"}`;

const statePath = (): string => path.join(tree, STATE);

const wroteState = (): string => `red-check: wrote the state file ${statePath()}`;

const remindEnvironment = (): NodeJS.ProcessEnv => ({ GH_TOKEN: TOKEN });

/** The gh calls a run of `--remind` made; the pull request listing of a local run among them. */
const ghCalls = (): string => logOf(ghLog);

/** The issues of the label as `gh issue list --json number,title` answers. */
const openIssues = (...issues: readonly { readonly number: number; readonly title: string }[]) =>
  JSON.stringify(issues);

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "red-check-")));
  tree = path.join(scratch, "tree");
  bin = path.join(scratch, "bin");
  tmpRoot = path.join(scratch, "tmp");
  gatesLog = path.join(scratch, "gates.log");
  ghLog = path.join(scratch, "gh.log");
  mkdirSync(tree);
  mkdirSync(bin);
  mkdirSync(tmpRoot);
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
        gateLine("holds", "UNMEASURED", "exit 1: its document says complete: false"),
        GREEN.watchlist,
        GREEN.dedupe,
        GREEN.window,
        summary([], ["holds"], head)
      )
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

  it("reads a gate that is missing, killed or silent as unmeasured, never green", () => {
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

  it("exits 3, never 1, when the run itself fails", () => {
    plant();
    const missing = path.join(scratch, "no-such-directory");

    const result = run([], { TMPDIR: missing });

    expect(result).toStrictEqual({
      status: 3,
      stdout: "",
      stderr: lines(
        `red-check: the run failed, so no gate is judged: ENOENT: no such file or directory, mkdtemp '${missing}/red-check-holds-XXXXXX'`
      ),
    });
  });

  it("prints the text of a report with its control characters escaped", () => {
    const advisory = makeAdvisory({ module_name: "minimist\u001b[2J\nwindow\tGREEN" });
    const head = plant(
      makeGates({ audit: { stdout: makeAuditReport({ 1097678: advisory }), exit: 1 } })
    );

    const result = run();

    expect(result.stdout.split("\n").slice(0, 1)).toStrictEqual([
      gateLine(
        "audit",
        "RED",
        "exit 1: 1 advisory: minimist\\u001b[2J\\u000awindow\\u0009GREEN GHSA-xvch-5gv4-984h (critical)"
      ),
    ]);
    expect(result.stdout.split("\n").at(-2)).toBe(summary(["audit"], [], head));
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
      ["2026-12-01-window.json", "2026-12-03-window.json", "2026-12-03-window-2.json"],
      { stdout: JSON.stringify(pulls) }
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

  it("writes dependabot unread, and keeps its exit code, when the listing fails", () => {
    const head = plant(makeGates({ window: { exit: 1 } }), [], {
      stderr:
        "HTTP 502: Bad Gateway (https://api.github.com/repos/{owner}/{repo}/pulls)\nsecond line\n",
      exit: 1,
    });

    const result = run();

    expect(result.status).toBe(1);
    expect(result.stderr).toBe(
      lines(
        "red-check: the open pull requests could not be listed (HTTP 502: Bad Gateway (https://api.github.com/repos/{owner}/{repo}/pulls)), so the state file reads dependabot unread",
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
    const head = plant(makeGates(), [], { stdout: JSON.stringify(page) });

    const result = run();

    expect(result.status).toBe(0);
    expect(result.stderr).toBe(
      lines(
        "red-check: the open pull requests fill the page of 100, so the state file reads dependabot unread",
        wroteState()
      )
    );
    expect(readFileSync(statePath(), "utf8")).toBe(
      stateText(makeState({ head, dependabot: { unread: "full-page" } }))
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

    const result = run([], {}, linked);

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
  it("writes no state under --remind", () => {
    plant();
    writeGh([{ match: OPEN_ISSUES_CALL, reply: { stdout: openIssues() } }]);

    const result = run(["--remind"], remindEnvironment());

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
      [
        `The clock-driven gate \`${gate}\` is red on ${TODAY} at ${head.slice(0, 7)}: ${detail}`,
        "",
        `Reproduce it on a checkout of \`main\` with \`${reproduce}\`; \`pnpm check:red\` runs the five clock-driven gates.`,
        "",
        "Opened by `node scripts/testing/red-check.mjs --remind`: it comments here once a day while the gate stays red, and closes this issue on the first run that finds the gate green.",
      ].join("\n");

    const result = run(["--remind"], remindEnvironment());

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

    const result = run(["--remind"], remindEnvironment());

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

    const result = run(["--remind"], remindEnvironment());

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

    const result = run(["--remind"], remindEnvironment());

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
});
