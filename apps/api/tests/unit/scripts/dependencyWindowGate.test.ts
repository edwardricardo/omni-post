/**
 * @file dependencyWindowGate.test.ts
 * @description Pins `scripts/testing/dependency-window-gate.mjs`, the record of ADR-0036's weekly
 *   dependency window and the gate that reads it. `--record` writes one row of
 *   `scripts/testing/dependency-window-history/` from the holds gate's measurement and the decisions
 *   its flags carry, and never rewrites a row. The gate is red when a week reaches Thursday 00:00
 *   UTC with a lag that was mature at its opening and no row dated inside it (R3), when the governing
 *   row omits a due lag (R4), misstates the measurement (R5) or passes a last-window lag by with no
 *   open pull request and no hold row (R6), when a row is dated in the future (R2), when a base row
 *   is edited or deleted or the head adds a row outside the current week (R7), when a history entry
 *   is no row (R1), and when ADR-0036 is superseded (R0).
 *
 *   Every case drives the command as a process over a scratch tree of its own: the measurement is a
 *   fixture handed in with `--lags`, the clock is `--instant`, the open pull requests are `--pulls`
 *   or a `gh` of the case's own on `PATH`, and the base is a git repository the case builds. The one
 *   case about a holds gate that measures at another instant runs a copy of the gate beside a holds
 *   gate of its own. No case reads the network, the clock, or the repository's own history.
 * @layer infrastructure
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { scriptBeside } from "./scriptBeside.test-helpers.js";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const GATE_SCRIPT = path.join(REPO_ROOT, "scripts/testing/dependency-window-gate.mjs");
/** The function the gate's own git calls run through, which drops the variables of another repository. */
const { gitEnvironment: withoutForeignGit } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/git-environment.mjs")
)) as { gitEnvironment: (environment?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv };
/** The rendering of a committed record under this repository's Prettier configuration. */
const { renderJson } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/record-helpers.mjs")
)) as { renderJson: (file: string, value: unknown) => Promise<string> };
/** The gate's row writer and the operations of Node it calls unless a case hands it others. */
const { createRow, ROW_FILE_SYSTEM } = (await import(GATE_SCRIPT)) as RowWriter;
const HISTORY = "scripts/testing/dependency-window-history";
const ADR = "docs/technical/ADR-0036-dependency-update-cadence.md";
const PREFIX = "dependency-window-gate: ";
const USAGE = [
  "usage: node scripts/testing/dependency-window-gate.mjs [--base <ref>] [--root <dir>] [--instant <iso>] [--lags <file>] [--pulls <file>]",
  "       node scripts/testing/dependency-window-gate.mjs --record [--take <name>=<pull>]... [--leave <name>=<reason>]... [--supersedes <row> --reason <text>] [--root <dir>] [--instant <iso>] [--lags <file>] [--pulls <file>]",
].join("\n");
const DAY_MS = 24 * 60 * 60 * 1000;
/** The ref every base case tags its base commit with. */
const BASE = "window-base";

/** The week every case lives in opens on Tuesday 2026-12-08 and reaches its deadline on Thursday. */
const TUESDAY = "2026-12-08T00:00:00.000Z";
const WEDNESDAY = "2026-12-09T12:00:00.000Z";
const BEFORE_THURSDAY = "2026-12-09T23:59:59.999Z";
const THURSDAY = "2026-12-10T00:00:00.000Z";
const THURSDAY_NOON = "2026-12-10T12:00:00.000Z";
const FRIDAY_ROW = "2026-12-11T09:00:00.000Z";
const FRIDAY = "2026-12-11T12:00:00.000Z";
const PREVIOUS_TUESDAY = "2026-12-01T00:00:00.000Z";
const FRIDAY_FILE = "2026-12-11-window.json";
const WEDNESDAY_FILE = "2026-12-09-window.json";

interface Lag {
  readonly name: string;
  readonly installed: string;
  readonly target: string;
  readonly state: string;
  readonly maturedAt: string;
  readonly heldBy: string | null;
}

interface Taken {
  readonly pull: number;
}

interface Left {
  readonly reason: string;
  readonly hold?: string;
}

type Decision = { readonly taken: Taken } | { readonly left: Left };

interface Row {
  readonly version: number;
  readonly instant: string;
  readonly supersedes?: string;
  readonly reason?: string;
  readonly updates: readonly Readonly<Record<string, unknown>>[];
}

interface Run {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface Call {
  readonly instant: string;
  readonly lags: readonly Lag[];
  readonly pulls?: readonly number[];
  readonly args?: readonly string[];
  readonly environment?: NodeJS.ProcessEnv;
  /** Fields that replace the measurement's own, for the cases about its shape. */
  readonly document?: Readonly<Record<string, unknown>>;
}

/** The operations of `node:fs` the gate's row writer calls, each of which a case may replace. */
interface RowFileSystem {
  readonly openSync: (file: string, flags: string) => number;
  readonly writeFileSync: (descriptor: number, text: string) => void;
  readonly fsyncSync: (descriptor: number) => void;
  readonly closeSync: (descriptor: number) => void;
  readonly linkSync: (existing: string, link: string) => void;
  readonly unlinkSync: (file: string) => void;
}

/** A row the gate's row writer puts in a history directory. */
interface RowRequest {
  readonly directory: string;
  readonly day: string;
  readonly copies: number;
  readonly text: string;
  readonly counts: string;
}

/** What the command prints and exits with, as the gate's functions return it. */
interface Outcome {
  readonly exitCode: number;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

interface RowWriter {
  readonly createRow: (row: RowRequest, fileSystem?: RowFileSystem) => Outcome;
  readonly ROW_FILE_SYSTEM: RowFileSystem;
}

const makeLag = (overrides: Partial<Lag> = {}): Lag => ({
  name: "knip",
  installed: "6.48.0",
  target: "6.49.0",
  state: "within-budget",
  maturedAt: "2026-12-04T08:00:00.000Z",
  heldBy: null,
  ...overrides,
});

const makeRow = (overrides: Partial<Row> = {}): Row => ({
  version: 1,
  instant: FRIDAY_ROW,
  updates: [],
  ...overrides,
});

/** Mature on 2026-12-04: due when the week opens, 3 days into its budget. */
const KNIP = makeLag();
/** Mature on 2026-11-13: 24 days into its budget when the week opens, so at its last window. */
const AUTOCANNON = makeLag({
  name: "autocannon",
  installed: "8.0.0",
  target: "9.0.0",
  maturedAt: "2026-11-13T09:12:44.000Z",
});
/** Past the budget and covered by its hold row. */
const ESLINT = makeLag({
  name: "eslint",
  installed: "9.39.5",
  target: "10.16.0",
  state: "held",
  maturedAt: "2026-08-02T10:00:00.000Z",
  heldBy: "`eslint`",
});
/** Mature on Tuesday at 10:00 UTC, after the week opened: the next window's. */
const VITE = makeLag({
  name: "vite",
  installed: "8.3.2",
  target: "8.4.0",
  maturedAt: "2026-12-08T10:00:00.000Z",
});
/** A package of the measurement that is no lag. */
const PRETTIER = { name: "prettier", installed: "3.10.1", target: "3.10.1", state: "at-latest" };

const LEAVE_KNIP: Decision = { left: { reason: "goes with next week's group" } };
const LEAVE_HELD_ESLINT: Decision = { left: { reason: "held", hold: "`eslint`" } };

let scratch = "";
let root = "";

const write = (file: string, text: string | Uint8Array): void => {
  const full = path.join(root, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
};

const writeAdr = (supersededBy: string): void =>
  write(
    ADR,
    [
      "# ADR-0036: Dependency update cadence — security immediate, a Tuesday window, a 30-day budget",
      "",
      "- **Status**: Accepted",
      "- **Supersedes**: —",
      `- **Superseded by**: ${supersededBy}`,
      "",
      "## Context",
      "",
    ].join("\n")
  );

const daysFrom = (maturedAt: string, instant: string): number =>
  Math.floor((Date.parse(instant) - Date.parse(maturedAt)) / DAY_MS);

/** The update a row holds for a lag measured at `instant`, before its decision. */
const measuredEntry = (lag: Lag, instant: string): Readonly<Record<string, unknown>> => ({
  name: lag.name,
  installed: lag.installed,
  target: lag.target,
  maturedAt: lag.maturedAt,
  days: daysFrom(lag.maturedAt, instant),
});

const entryOf = (
  lag: Lag,
  instant: string,
  decision: Decision
): Readonly<Record<string, unknown>> => ({ ...measuredEntry(lag, instant), ...decision });

/** A row as `--record` writes it: its keys in the row's order, two spaces, one final newline. */
const rowText = (row: Row): string =>
  `${JSON.stringify(
    {
      version: row.version,
      instant: row.instant,
      ...(row.supersedes !== undefined && { supersedes: row.supersedes }),
      ...(row.reason !== undefined && { reason: row.reason }),
      updates: row.updates,
    },
    null,
    2
  )}\n`;

const writeRow = (name: string, row: Row): void => write(`${HISTORY}/${name}`, rowText(row));

const readRow = (name: string): string => readFileSync(path.join(root, HISTORY, name), "utf8");

/** The history's file names, or none when the directory does not exist. */
const historyFiles = (): string[] => {
  try {
    return readdirSync(path.join(root, HISTORY)).sort();
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
};

/** The holds gate's `--json` document of `lags`, measured at `instant`, written outside the root. */
const writeLags = (
  instant: string,
  lags: readonly Lag[],
  document: Readonly<Record<string, unknown>> = {}
): string => {
  const packages: readonly { readonly name: string }[] = [
    PRETTIER,
    ...lags.map((lag) => ({
      name: lag.name,
      installed: lag.installed,
      target: lag.target,
      state: lag.state,
      maturedAt: lag.maturedAt,
      days: daysFrom(lag.maturedAt, instant),
      heldBy: lag.heldBy,
    })),
  ];
  const file = path.join(scratch, "lags.json");
  writeFileSync(
    file,
    `${JSON.stringify(
      {
        version: 1,
        instant,
        complete: true,
        packages: [...packages].sort((left, right) =>
          left.name < right.name ? -1 : Number(left.name > right.name)
        ),
        ...document,
      },
      null,
      2
    )}\n`
  );
  return file;
};

/** The open pull requests as GitHub's listing answers them, written outside the root. */
const writePulls = (numbers: readonly number[]): string => {
  const file = path.join(scratch, "pulls.json");
  writeFileSync(
    file,
    JSON.stringify(numbers.map((number) => ({ number, user: { login: "dependabot[bot]" } })))
  );
  return file;
};

const run = (
  args: readonly string[],
  environment: NodeJS.ProcessEnv = {},
  script = GATE_SCRIPT
): Run => {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, FITNESS_BASE_REF: "", ...environment },
  });
  return { status: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
};

const gate = ({ instant, lags, pulls, args = [], environment = {}, document = {} }: Call): Run =>
  run(
    [
      "--root",
      root,
      "--instant",
      instant,
      "--lags",
      writeLags(instant, lags, document),
      ...(pulls === undefined ? [] : ["--pulls", writePulls(pulls)]),
      ...args,
    ],
    environment
  );

const record = (call: Call): Run => gate({ ...call, args: ["--record", ...(call.args ?? [])] });

const lines = (...texts: readonly string[]): string => texts.map((text) => `${text}\n`).join("");

const passed = (
  week: { readonly opened: string; readonly deadline: string },
  counts: { readonly measured: number; readonly due: number },
  governing: string | null,
  base = "none (R7 skipped)"
): Run => ({
  status: 0,
  stdout: lines(
    `${PREFIX}PASS`,
    `${PREFIX}week opened ${week.opened}, deadline ${week.deadline}, lags measured ${String(counts.measured)}, due at the opening ${String(counts.due)}`,
    `${PREFIX}governing row: ${governing === null ? "none" : `${HISTORY}/${governing}`}`,
    `${PREFIX}base: ${base}`
  ),
  stderr: "",
});

const THIS_WEEK = { opened: TUESDAY, deadline: THURSDAY };

const outcome = (status: number, ...texts: readonly string[]): Run => ({
  status,
  stdout: "",
  stderr: lines(...texts.map((text) => `${PREFIX}${text}`)),
});
const refused = (...texts: readonly string[]): Run => outcome(1, ...texts);
const unread = (...texts: readonly string[]): Run => outcome(3, ...texts);
const usage = (problem: string): Run => ({
  status: 2,
  stdout: "",
  stderr: `${PREFIX}${problem}\n${USAGE}\n`,
});

const recorded = (name: string, counts: string): Run => ({
  status: 0,
  stdout: `${PREFIX}recorded ${HISTORY}/${name}: ${counts}\n`,
  stderr: "",
});

/** A failure as `node:fs` raises it, carrying the code a case chooses. */
const systemError = (code: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: raised by the case`), { code });

/** The outcome the gate's row writer returns, every line prefixed as the command prints it. */
const rowOutcome = (
  exitCode: number,
  stdout: readonly string[],
  stderr: readonly string[]
): Outcome => ({
  exitCode,
  stdout: stdout.map((line) => `${PREFIX}${line}`),
  stderr: stderr.map((line) => `${PREFIX}${line}`),
});

/** The environment of the suite's own git calls: the root's repository and no host configuration. */
const gitEnvironment = (): NodeJS.ProcessEnv => ({
  ...withoutForeignGit(process.env),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
});
const git = (...args: readonly string[]): string =>
  execFileSync("git", args, { cwd: root, env: gitEnvironment(), encoding: "utf8" });

/** Commits the root as it stands and tags the commit `BASE`. */
const commitBase = (): void => {
  git("init", "--quiet", "--initial-branch=main");
  git("add", "--all");
  git(
    "-c",
    "user.email=gate@example.test",
    "-c",
    "user.name=Gate",
    "commit",
    "--quiet",
    "-m",
    "base"
  );
  git("tag", BASE);
};

/** A `gh` of the case's own: it logs each call's arguments beside itself and prints `answer`. */
const fakeGh = (answer: string): string => {
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "gh"),
    [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'fs.appendFileSync(path.join(__dirname, "calls.log"), JSON.stringify(process.argv.slice(2)) + "\\n");',
      `process.stdout.write(${JSON.stringify(answer)});`,
    ].join("\n"),
    { mode: 0o755 }
  );
  return bin;
};

/** The calls a `fakeGh` logged, one JSON line each; empty when it was never called. */
const callsOf = (bin: string): string => {
  try {
    return readFileSync(path.join(bin, "calls.log"), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "";
    throw error;
  }
};

/** A `gh` of the case's own that fails: it logs each call, prints `stderr` there and exits 1. */
const failingGh = (stderr: string): string => {
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(
    path.join(bin, "gh"),
    [
      `#!${process.execPath}`,
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'fs.appendFileSync(path.join(__dirname, "calls.log"), JSON.stringify(process.argv.slice(2)) + "\\n");',
      `process.stderr.write(${JSON.stringify(stderr)});`,
      "process.exitCode = 1;",
    ].join("\n"),
    { mode: 0o755 }
  );
  return bin;
};

const withGh = (bin: string): NodeJS.ProcessEnv => ({
  PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
});

/**
 * A copy of the gate and of every module it reaches, beside a holds gate of the case's own, so a
 * case can hand the gate a measurement the real holds gate would never write. Returns the copy's
 * path.
 */
const gateBeside = (holdsGate: string): string =>
  scriptBeside({
    repoRoot: REPO_ROOT,
    script: GATE_SCRIPT,
    into: path.join(scratch, "tool"),
    beside: { "scripts/testing/holds-gate.mjs": holdsGate },
  });

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "dependency-window-gate-"));
  root = path.join(scratch, "root");
  mkdirSync(root);
  writeAdr("—");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("--record, the row of a window", () => {
  it("writes one row with every due lag, taken or left, when each has a decision", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [AUTOCANNON, ESLINT, KNIP, VITE],
      pulls: [1091],
      args: ["--take", "autocannon=1091", "--leave", "knip=goes with next week's group"],
    });

    expect(result).toStrictEqual(recorded(WEDNESDAY_FILE, "1 taken, 2 left (1 held)"));
    expect(historyFiles()).toStrictEqual([WEDNESDAY_FILE]);
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({
          instant: WEDNESDAY,
          updates: [
            entryOf(AUTOCANNON, WEDNESDAY, { taken: { pull: 1091 } }),
            entryOf(ESLINT, WEDNESDAY, LEAVE_HELD_ESLINT),
            entryOf(KNIP, WEDNESDAY, LEAVE_KNIP),
          ],
        })
      )
    );
  });

  it("defaults a held lag to left with its hold row", () => {
    const result = record({ instant: WEDNESDAY, lags: [ESLINT] });

    expect(result).toStrictEqual(recorded(WEDNESDAY_FILE, "0 taken, 1 left (1 held)"));
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({ instant: WEDNESDAY, updates: [entryOf(ESLINT, WEDNESDAY, LEAVE_HELD_ESLINT)] })
      )
    );
  });

  it("refuses when a due lag has no decision, naming it", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [AUTOCANNON, ESLINT, KNIP],
      pulls: [1091],
      args: ["--take", "autocannon=1091"],
    });

    expect(result).toStrictEqual(
      refused(
        `knip was due when the week opened ${TUESDAY} and has no decision: give --take knip=<pull> or --leave knip=<reason>`
      )
    );
    expect(historyFiles()).toStrictEqual([]);
  });

  it("refuses --take for a pull request that is not open", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [AUTOCANNON, KNIP],
      pulls: [1091],
      args: ["--take", "autocannon=99999", "--leave", "knip=goes with next week's group"],
    });

    expect(result).toStrictEqual(
      refused("--take autocannon=99999: #99999 is not an open pull request")
    );
    expect(historyFiles()).toStrictEqual([]);
  });

  it("refuses --leave for a last-window lag with no hold row", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [AUTOCANNON, KNIP],
      args: ["--leave", "autocannon=waits for its peer", "--leave", "knip=goes with the group"],
    });

    expect(result).toStrictEqual(
      refused(
        `--leave autocannon: autocannon was 23 days or more into its budget when the week opened ${TUESDAY} and no hold row names it, so the gate would be red on this row: take it by an open pull request, or add its hold row`
      )
    );
    expect(historyFiles()).toStrictEqual([]);
  });

  it("refuses a name that is no current lag", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      pulls: [1091],
      args: ["--leave", "knip=goes with the group", "--take", "prettier=1091"],
    });

    expect(result).toStrictEqual(
      refused("--take prettier: prettier is no current lag of the measurement")
    );
    expect(historyFiles()).toStrictEqual([]);
  });

  it("refuses a second row for the week without --supersedes", () => {
    const tuesdayRow = makeRow({
      instant: "2026-12-08T09:00:00.000Z",
      updates: [entryOf(KNIP, "2026-12-08T09:00:00.000Z", LEAVE_KNIP)],
    });
    writeRow("2026-12-08-window.json", tuesdayRow);

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: ["--leave", "knip=goes with the group"],
    });

    expect(result).toStrictEqual(
      refused(
        `the week opened ${TUESDAY} already has ${HISTORY}/2026-12-08-window.json: a correction names it with --supersedes 2026-12-08-window.json --reason <text>`
      )
    );
    expect(historyFiles()).toStrictEqual(["2026-12-08-window.json"]);
    expect(readRow("2026-12-08-window.json")).toBe(rowText(tuesdayRow));
  });

  it("writes a superseding row that names the first and its reason", () => {
    writeRow(
      "2026-12-08-window.json",
      makeRow({
        instant: "2026-12-08T09:00:00.000Z",
        updates: [entryOf(KNIP, "2026-12-08T09:00:00.000Z", LEAVE_KNIP)],
      })
    );

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      pulls: [1092],
      args: [
        "--take",
        "knip=1092",
        "--supersedes",
        "2026-12-08-window.json",
        "--reason",
        "knip is taken after all",
      ],
    });

    expect(result).toStrictEqual(recorded(WEDNESDAY_FILE, "1 taken, 0 left (0 held)"));
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({
          instant: WEDNESDAY,
          supersedes: "2026-12-08-window.json",
          reason: "knip is taken after all",
          updates: [entryOf(KNIP, WEDNESDAY, { taken: { pull: 1092 } })],
        })
      )
    );
  });

  it("never overwrites an existing row", () => {
    const morningRow = makeRow({
      instant: "2026-12-09T08:00:00.000Z",
      updates: [entryOf(KNIP, "2026-12-09T08:00:00.000Z", LEAVE_KNIP)],
    });
    writeRow(WEDNESDAY_FILE, morningRow);

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: [
        "--leave",
        "knip=goes with the group after next",
        "--supersedes",
        WEDNESDAY_FILE,
        "--reason",
        "the group moved",
      ],
    });

    expect(result).toStrictEqual(recorded("2026-12-09-window-2.json", "0 taken, 1 left (0 held)"));
    expect(historyFiles()).toStrictEqual(["2026-12-09-window-2.json", WEDNESDAY_FILE]);
    expect(readRow(WEDNESDAY_FILE)).toBe(rowText(morningRow));
  });

  it("refuses a history that holds a row dated after the instant", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: ["--leave", "knip=goes with the group"],
    });

    expect(result).toStrictEqual(
      refused(
        `R2 ${HISTORY}/${FRIDAY_FILE}: its instant ${FRIDAY_ROW} is after now, ${WEDNESDAY}: a row is never dated in the future`
      )
    );
    expect(historyFiles()).toStrictEqual([FRIDAY_FILE]);
  });

  it("refuses --take for a pull request that is not open, whatever the lag's age", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      pulls: [1091],
      args: ["--take", "knip=99999"],
    });

    expect(result).toStrictEqual(refused("--take knip=99999: #99999 is not an open pull request"));
    expect(historyFiles()).toStrictEqual([]);
  });

  it("refuses --supersedes naming a row of another week, naming the row that stands", () => {
    writeRow("2026-12-04-window.json", makeRow({ instant: "2026-12-04T10:00:00.000Z" }));
    writeRow(
      "2026-12-08-window.json",
      makeRow({
        instant: "2026-12-08T09:00:00.000Z",
        updates: [entryOf(KNIP, "2026-12-08T09:00:00.000Z", LEAVE_KNIP)],
      })
    );

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: [
        "--leave",
        "knip=goes with the group",
        "--supersedes",
        "2026-12-04-window.json",
        "--reason",
        "restates the window",
      ],
    });

    expect(result).toStrictEqual(
      refused(
        `--supersedes 2026-12-04-window.json: the row that stands for the week opened ${TUESDAY} is ${HISTORY}/2026-12-08-window.json`
      )
    );
    expect(historyFiles()).toStrictEqual(["2026-12-04-window.json", "2026-12-08-window.json"]);
  });

  it("refuses --supersedes when the week has no row, even when the open listing cannot be read", () => {
    writeRow("2026-12-04-window.json", makeRow({ instant: "2026-12-04T10:00:00.000Z" }));
    const missing = path.join(scratch, "no-pulls.json");

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: [
        "--take",
        "knip=1092",
        "--pulls",
        missing,
        "--supersedes",
        "2026-12-04-window.json",
        "--reason",
        "restates the window",
      ],
    });

    expect(result).toStrictEqual(
      refused(
        `--supersedes 2026-12-04-window.json: the week opened ${TUESDAY} has no row to supersede`,
        `the open pull requests ${missing} could not be read (ENOENT)`
      )
    );
    expect(historyFiles()).toStrictEqual(["2026-12-04-window.json"]);
  });

  it("writes a lag not yet due when a flag names it", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP, VITE],
      pulls: [1093],
      args: ["--leave", "knip=goes with next week's group", "--take", "vite=1093"],
    });

    expect(result).toStrictEqual(recorded(WEDNESDAY_FILE, "1 taken, 1 left (0 held)"));
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({
          instant: WEDNESDAY,
          updates: [
            entryOf(KNIP, WEDNESDAY, LEAVE_KNIP),
            entryOf(VITE, WEDNESDAY, { taken: { pull: 1093 } }),
          ],
        })
      )
    );
  });

  it("writes every shape of row in the form Prettier keeps under the repository's configuration", async () => {
    const empty = record({ instant: "2026-12-04T10:00:00.000Z", lags: [] });
    const decided = record({
      instant: "2026-12-09T08:00:00.000Z",
      lags: [ESLINT, KNIP, VITE],
      pulls: [1092],
      args: ["--take", "knip=1092", "--leave", "vite=goes with the group"],
    });
    const correction = record({
      instant: WEDNESDAY,
      lags: [ESLINT, KNIP, VITE],
      pulls: [1092],
      args: [
        "--take",
        "knip=1092",
        "--leave",
        "vite=goes with the group",
        "--supersedes",
        WEDNESDAY_FILE,
        "--reason",
        "restates the window",
      ],
    });
    const names = historyFiles();

    const rendered = await Promise.all(
      names.map((name) =>
        renderJson(path.join(REPO_ROOT, HISTORY, name), JSON.parse(readRow(name)) as unknown)
      )
    );

    expect([empty.status, decided.status, correction.status]).toStrictEqual([0, 0, 0]);
    expect(names).toStrictEqual([
      "2026-12-04-window.json",
      "2026-12-09-window-2.json",
      WEDNESDAY_FILE,
    ]);
    expect(rendered).toStrictEqual(names.map(readRow));
  });

  it("leaves the history holding the row alone, whole, and no other file when it records", () => {
    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: ["--leave", "knip=goes with the group"],
    });

    expect(result).toStrictEqual(recorded(WEDNESDAY_FILE, "0 taken, 1 left (0 held)"));
    expect(historyFiles()).toStrictEqual([WEDNESDAY_FILE]);
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({
          instant: WEDNESDAY,
          updates: [entryOf(KNIP, WEDNESDAY, { left: { reason: "goes with the group" } })],
        })
      )
    );
  });

  it("refuses a second run for the same week, leaving the first row's bytes and no other file", () => {
    const morning = "2026-12-09T08:00:00.000Z";
    const first = record({
      instant: morning,
      lags: [KNIP],
      args: ["--leave", "knip=goes with the group"],
    });

    const second = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: ["--leave", "knip=goes with the group after next"],
    });

    expect(first).toStrictEqual(recorded(WEDNESDAY_FILE, "0 taken, 1 left (0 held)"));
    expect(second).toStrictEqual(
      refused(
        `the week opened ${TUESDAY} already has ${HISTORY}/${WEDNESDAY_FILE}: a correction names it with --supersedes ${WEDNESDAY_FILE} --reason <text>`
      )
    );
    expect(historyFiles()).toStrictEqual([WEDNESDAY_FILE]);
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({
          instant: morning,
          updates: [entryOf(KNIP, morning, { left: { reason: "goes with the group" } })],
        })
      )
    );
  });
});

describe("--record's file-system steps, in process", () => {
  const ROW = rowText(
    makeRow({ instant: WEDNESDAY, updates: [entryOf(KNIP, WEDNESDAY, LEAVE_KNIP)] })
  );
  const ROW_NAME = WEDNESDAY_FILE;
  /** The row of the week as `recordWindow` hands it over, into the root's history. */
  const request = (): RowRequest => {
    const directory = path.join(root, HISTORY);
    mkdirSync(directory, { recursive: true });
    return {
      directory,
      day: "2026-12-09",
      copies: 1,
      text: ROW,
      counts: "0 taken, 1 left (0 held)",
    };
  };
  /** Node's own operations, the one that opens the sibling logging each path it opens. */
  const loggingOpens = (opened: string[]): RowFileSystem => ({
    ...ROW_FILE_SYSTEM,
    openSync: (file, flags) => {
      opened.push(file);
      return ROW_FILE_SYSTEM.openSync(file, flags);
    },
  });

  it.each(["EFBIG", "ENOSPC"])(
    "exits 3 and leaves no file in the history when the write fails after the sibling exists: %s",
    (code) => {
      const opened: string[] = [];
      const row = request();

      const result = createRow(row, {
        ...loggingOpens(opened),
        writeFileSync: () => {
          throw systemError(code);
        },
      });

      expect(result).toStrictEqual(
        rowOutcome(
          3,
          [],
          [
            `the row for 2026-12-09 could not be written to ${HISTORY} (${code}), so none was recorded`,
          ]
        )
      );
      expect(opened.map((file) => path.dirname(file))).toStrictEqual([row.directory]);
      expect(historyFiles()).toStrictEqual([]);
    }
  );

  it.each(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"])(
    "exits 3 naming a file system that refuses hard links, and leaves no file in the history, when the link is refused: %s",
    (code) => {
      const result = createRow(request(), {
        ...ROW_FILE_SYSTEM,
        linkSync: () => {
          throw systemError(code);
        },
      });

      expect(result).toStrictEqual(
        rowOutcome(
          3,
          [],
          [
            `the file system of ${HISTORY} refuses hard links (${code}), so no row was recorded: --record needs one that accepts a hard link inside the history directory`,
          ]
        )
      );
      expect(historyFiles()).toStrictEqual([]);
    }
  );

  it("prints the recorded line, names the sibling left behind and exits 3 when the sibling cannot be removed", () => {
    const opened: string[] = [];

    const result = createRow(request(), {
      ...loggingOpens(opened),
      unlinkSync: () => {
        throw systemError("EBUSY");
      },
    });
    const sibling = path.basename(opened[0] ?? "");

    expect(sibling).toMatch(/^\.2026-12-09-window\.\d+\.[0-9a-f]{12}\.partial$/);
    expect(result).toStrictEqual(
      rowOutcome(
        3,
        [`recorded ${HISTORY}/${ROW_NAME}: 0 taken, 1 left (0 held)`],
        [
          `${HISTORY}/${sibling} could not be removed (EBUSY): it is no row, so R1 refuses the history until it is removed`,
        ]
      )
    );
    expect(historyFiles()).toStrictEqual([sibling, ROW_NAME]);
    expect(readRow(ROW_NAME)).toBe(ROW);
  });

  it("records the row and exits 0 when the sibling is already gone by the time it is removed", () => {
    const result = createRow(request(), {
      ...ROW_FILE_SYSTEM,
      unlinkSync: (file) => {
        ROW_FILE_SYSTEM.unlinkSync(file);
        throw systemError("ENOENT");
      },
    });

    expect(result).toStrictEqual(
      rowOutcome(0, [`recorded ${HISTORY}/${ROW_NAME}: 0 taken, 1 left (0 held)`], [])
    );
    expect(historyFiles()).toStrictEqual([ROW_NAME]);
    expect(readRow(ROW_NAME)).toBe(ROW);
  });

  it("exits 3 with no row recorded, and leaves no file in the history, when the link fails for a reason that is no refusal of hard links: EIO", () => {
    const result = createRow(request(), {
      ...ROW_FILE_SYSTEM,
      linkSync: () => {
        throw systemError("EIO");
      },
    });

    expect(result).toStrictEqual(
      rowOutcome(
        3,
        [],
        [`the row for 2026-12-09 could not be written to ${HISTORY} (EIO), so none was recorded`]
      )
    );
    expect(historyFiles()).toStrictEqual([]);
  });

  it("exits 3 and neither links nor removes anything when the sibling cannot be created", () => {
    const touched: string[] = [];

    const result = createRow(request(), {
      ...ROW_FILE_SYSTEM,
      openSync: () => {
        throw systemError("EACCES");
      },
      linkSync: (existing, target) => {
        touched.push(`link ${String(target)}`);
        ROW_FILE_SYSTEM.linkSync(existing, target);
      },
      unlinkSync: (file) => {
        touched.push(`unlink ${String(file)}`);
        ROW_FILE_SYSTEM.unlinkSync(file);
      },
    });

    expect(result).toStrictEqual(
      rowOutcome(
        3,
        [],
        [`the row for 2026-12-09 could not be written to ${HISTORY} (EACCES), so none was recorded`]
      )
    );
    expect(touched).toStrictEqual([]);
    expect(historyFiles()).toStrictEqual([]);
  });
});

describe("the gate: the window left a row (R3)", () => {
  it("exits 1 at Thursday 00:00:00Z when the only row is the previous week's", () => {
    const mondayRow = "2026-12-07T10:00:00.000Z";
    writeRow(
      "2026-12-07-window.json",
      makeRow({ instant: mondayRow, updates: [entryOf(KNIP, mondayRow, LEAVE_KNIP)] })
    );

    const result = gate({ instant: THURSDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R3 the week opened ${TUESDAY} reached its deadline ${THURSDAY} with knip due at its opening and no row dated inside it: run the window and record it (node scripts/testing/dependency-window-gate.mjs --record)`
      )
    );
  });

  it("exits 0 at Thursday 00:00:00Z when the week's row is dated Tuesday 00:00:00.000Z", () => {
    writeRow(
      "2026-12-08-window.json",
      makeRow({ instant: TUESDAY, updates: [entryOf(KNIP, TUESDAY, LEAVE_KNIP)] })
    );

    const result = gate({ instant: THURSDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      passed(THIS_WEEK, { measured: 1, due: 1 }, "2026-12-08-window.json")
    );
  });

  it("counts a lag that matured at Tuesday 00:00:00.000Z as due at the opening", () => {
    const atOpening = makeLag({ maturedAt: TUESDAY });

    const result = gate({ instant: THURSDAY, lags: [atOpening] });

    expect(result).toStrictEqual(
      refused(
        `R3 the week opened ${TUESDAY} reached its deadline ${THURSDAY} with knip due at its opening and no row dated inside it: run the window and record it (node scripts/testing/dependency-window-gate.mjs --record)`
      )
    );
  });

  it("exits 0 on a Wednesday with due lags and no row", () => {
    const result = gate({ instant: WEDNESDAY, lags: [AUTOCANNON, KNIP] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 2, due: 2 }, null));
  });

  it("exits 1 at Thursday 00:00:00Z with a due lag and no row for the week", () => {
    const result = gate({ instant: THURSDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R3 the week opened ${TUESDAY} reached its deadline ${THURSDAY} with knip due at its opening and no row dated inside it: run the window and record it (node scripts/testing/dependency-window-gate.mjs --record)`
      )
    );
  });

  it("exits 0 one millisecond before", () => {
    const result = gate({ instant: BEFORE_THURSDAY, lags: [KNIP] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, null));
  });

  it("reads the week in UTC whatever the time zone of its environment", () => {
    const environment = { TZ: "Pacific/Kiritimati" };

    const before = gate({ instant: BEFORE_THURSDAY, lags: [KNIP], environment });
    const at = gate({ instant: THURSDAY, lags: [KNIP], environment });

    expect(before.status).toBe(0);
    expect(at.status).toBe(1);
  });

  it("exits 0 on a Thursday when every lag matured after Tuesday 00:00Z", () => {
    const result = gate({ instant: THURSDAY_NOON, lags: [VITE] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 0 }, null));
  });

  it("exits 0 when the week has a row dated on its Friday", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({
        updates: [
          entryOf(ESLINT, FRIDAY_ROW, LEAVE_HELD_ESLINT),
          entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP),
        ],
      })
    );

    const result = gate({ instant: FRIDAY, lags: [ESLINT, KNIP, VITE] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 3, due: 2 }, FRIDAY_FILE));
  });
});

describe("the gate: the governing row (R4 to R6)", () => {
  it("exits 1 when the governing row omits a lag that was due at its week's opening", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(ESLINT, FRIDAY_ROW, LEAVE_HELD_ESLINT)] }));

    const result = gate({ instant: FRIDAY, lags: [ESLINT, KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R4 ${HISTORY}/${FRIDAY_FILE} has no entry for knip, a lag due when its week opened ${TUESDAY}`
      )
    );
  });

  it("exits 1 when an entry's maturedAt differs from the measurement's for the same installed version", () => {
    const younger = makeLag({ maturedAt: "2026-12-05T08:00:00.000Z" });
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(younger, FRIDAY_ROW, LEAVE_KNIP)] }));

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R5 ${HISTORY}/${FRIDAY_FILE}: knip 6.48.0 matured at 2026-12-04T08:00:00.000Z, not at 2026-12-05T08:00:00.000Z as the row says`
      )
    );
  });

  it("exits 1 when left.hold names a hold row the table does not hold", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({
        updates: [entryOf(KNIP, FRIDAY_ROW, { left: { reason: "held", hold: "`knip`" } })],
      })
    );

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R5 ${HISTORY}/${FRIDAY_FILE}: knip is left with the hold row \`knip\`, but no hold row covers it`
      )
    );
  });

  it("exits 1 when a last-window lag is left with no hold row", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({
        updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { left: { reason: "waits for its peer" } })],
      })
    );

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON] });

    expect(result).toStrictEqual(
      refused(
        `R6 autocannon was 23 days or more into its budget when the week opened ${TUESDAY} and no hold row names it, but ${HISTORY}/${FRIDAY_FILE} leaves it: its budget ends before the next window opens`
      )
    );
  });

  it("exits 0 when a hold row names the last-window lag", () => {
    const held = makeLag({ ...AUTOCANNON, heldBy: "`autocannon`" });
    writeRow(
      FRIDAY_FILE,
      makeRow({
        updates: [entryOf(held, FRIDAY_ROW, { left: { reason: "held", hold: "`autocannon`" } })],
      })
    );

    const result = gate({ instant: FRIDAY, lags: [held] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE));
  });

  it("exits 0 when the last-window lag is taken by an open pull request", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], pulls: [1088, 1091] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE));
  });

  it("exits 1 when its pull request is not in the open listing", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], pulls: [1088, 1090] });

    expect(result).toStrictEqual(
      refused(
        `R6 autocannon was 23 days or more into its budget when the week opened ${TUESDAY} and no hold row names it, but ${HISTORY}/${FRIDAY_FILE} takes it by #1091, which is not an open pull request: its budget ends before the next window opens`
      )
    );
  });

  it("counts last-window from the week's opening: a lag of 22 days 23 hours at Tuesday 00:00Z is not one, a lag of 23 days is", () => {
    const plant = (lag: Lag): void =>
      writeRow(
        FRIDAY_FILE,
        makeRow({ updates: [entryOf(lag, FRIDAY_ROW, { left: { reason: "waits for its peer" } })] })
      );
    const younger = makeLag({ ...AUTOCANNON, maturedAt: "2026-11-15T01:00:00.000Z" });
    const lastWindow = makeLag({ ...AUTOCANNON, maturedAt: "2026-11-15T00:00:00.000Z" });

    plant(younger);
    const notYet = gate({ instant: FRIDAY, lags: [younger] });
    plant(lastWindow);
    const last = gate({ instant: FRIDAY, lags: [lastWindow] });

    expect(notYet).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE));
    expect(last).toStrictEqual(
      refused(
        `R6 autocannon was 23 days or more into its budget when the week opened ${TUESDAY} and no hold row names it, but ${HISTORY}/${FRIDAY_FILE} leaves it: its budget ends before the next window opens`
      )
    );
  });

  it("makes no call to GitHub when no last-window lag is taken", () => {
    const held = makeLag({ ...AUTOCANNON, heldBy: "`autocannon`" });
    writeRow(
      FRIDAY_FILE,
      makeRow({
        updates: [
          entryOf(held, FRIDAY_ROW, { left: { reason: "held", hold: "`autocannon`" } }),
          entryOf(KNIP, FRIDAY_ROW, { taken: { pull: 1092 } }),
        ],
      })
    );
    const bin = fakeGh("[]");

    const result = gate({ instant: FRIDAY, lags: [held, KNIP], environment: withGh(bin) });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 2, due: 2 }, FRIDAY_FILE));
    expect(callsOf(bin)).toBe("");
  });

  it("lists the open pull requests through one gh call whose arguments are an array, asking for their numbers alone", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );
    const bin = fakeGh(JSON.stringify([{ number: 1091 }]));

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], environment: withGh(bin) });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE));
    expect(callsOf(bin)).toBe(
      `${JSON.stringify([
        "api",
        "repos/{owner}/{repo}/pulls?state=open&per_page=100",
        "--jq",
        "map({number})",
      ])}\n`
    );
  });
});

describe("the gate: rows are dated and never rewritten (R2, R7)", () => {
  it("exits 1 when a row is dated after the instant", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));

    const result = gate({ instant: WEDNESDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R2 ${HISTORY}/${FRIDAY_FILE}: its instant ${FRIDAY_ROW} is after now, ${WEDNESDAY}: a row is never dated in the future`
      )
    );
  });

  it("exits 1 against a base when a base row is edited", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));
    commitBase();
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, { left: { reason: "goes later" } })] })
    );

    const result = gate({
      instant: FRIDAY,
      lags: [KNIP],
      environment: { FITNESS_BASE_REF: BASE },
    });

    expect(result).toStrictEqual(
      refused(
        `R7 ${HISTORY}/${FRIDAY_FILE}: a row the base ${BASE} holds, edited on the head: a row is never rewritten`
      )
    );
  });

  it("exits 1 against a base when a base row is deleted", () => {
    const tuesdayRow = makeRow({
      instant: "2026-12-08T09:00:00.000Z",
      updates: [entryOf(KNIP, "2026-12-08T09:00:00.000Z", LEAVE_KNIP)],
    });
    writeRow("2026-12-08-window.json", tuesdayRow);
    commitBase();
    rmSync(path.join(root, HISTORY, "2026-12-08-window.json"));

    const result = gate({ instant: WEDNESDAY, lags: [KNIP], args: ["--base", BASE] });

    expect(result).toStrictEqual(
      refused(
        `R7 ${HISTORY}/2026-12-08-window.json: a row the base ${BASE} holds, deleted on the head: a row is never deleted`
      )
    );
  });

  it("exits 1 against a base when the head adds a row dated in an earlier week", () => {
    commitBase();
    writeRow("2026-12-04-window.json", makeRow({ instant: "2026-12-04T10:00:00.000Z" }));

    const result = gate({ instant: WEDNESDAY, lags: [KNIP], args: ["--base", BASE] });

    expect(result).toStrictEqual(
      refused(
        `R7 ${HISTORY}/2026-12-04-window.json: added against the base ${BASE} with its instant 2026-12-04T10:00:00.000Z outside the week that holds now, ${TUESDAY} to ${WEDNESDAY}: a row is added in the week it records`
      )
    );
  });

  it("skips the base rules and says so when no base is given", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));
    commitBase();
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, { left: { reason: "goes later" } })] })
    );

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE));
  });

  it("names the base it compared against when a base is given and nothing differs", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));
    commitBase();

    const result = gate({ instant: FRIDAY, lags: [KNIP], args: ["--base", BASE] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE, BASE));
  });

  it("exits 0 against a base when the head adds a row dated inside the current week", () => {
    commitBase();
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));

    const result = gate({ instant: FRIDAY, lags: [KNIP], args: ["--base", BASE] });

    expect(result).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE, BASE));
  });

  it("exits 1 when a base row's place holds a directory", () => {
    writeRow(FRIDAY_FILE, makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, LEAVE_KNIP)] }));
    commitBase();
    rmSync(path.join(root, HISTORY, FRIDAY_FILE));
    mkdirSync(path.join(root, HISTORY, FRIDAY_FILE));

    const result = gate({ instant: FRIDAY, lags: [KNIP], args: ["--base", BASE] });

    expect(result).toStrictEqual(
      refused(
        `R1 ${HISTORY}/${FRIDAY_FILE}: is not a regular file, so it is no row of the history`,
        `R7 ${HISTORY}/${FRIDAY_FILE}: a row the base ${BASE} holds, replaced on the head by a directory: a row is never rewritten`
      )
    );
  });
});

describe("the gate: its death condition (R0)", () => {
  it("exits 1 naming its own removal when ADR-0036 is superseded", () => {
    writeAdr("[ADR-0099](ADR-0099-weekly-window-retired.md)");

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R0 ${ADR} names [ADR-0099](ADR-0099-weekly-window-retired.md) under "Superseded by": the weekly window is retired, so delete this gate (scripts/testing/dependency-window-gate.mjs), its history (${HISTORY}/) and its script check:dependency-window in package.json`
      )
    );
  });

  it("exits 1 when ADR-0036 cannot be read, since its death condition cannot be", () => {
    rmSync(path.join(root, ADR));

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(`R0 ${ADR} could not be read (ENOENT), so the gate's death condition cannot be read`)
    );
  });

  it("exits 1 when ADR-0036 holds no Superseded by line", () => {
    write(ADR, "# ADR-0036: Dependency update cadence\n\n- **Status**: Accepted\n");

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(
      refused(
        `R0 ${ADR} holds no "Superseded by" line that reads — or names an ADR, so the gate's death condition cannot be read`
      )
    );
  });

  it("refuses --record with R0's verdict and writes no row when ADR-0036 is superseded", () => {
    writeAdr("[ADR-0099](ADR-0099-weekly-window-retired.md)");

    const result = record({
      instant: WEDNESDAY,
      lags: [KNIP],
      args: ["--leave", "knip=goes with the group"],
    });

    expect(result).toStrictEqual(
      refused(
        `R0 ${ADR} names [ADR-0099](ADR-0099-weekly-window-retired.md) under "Superseded by": the weekly window is retired, so delete this gate (scripts/testing/dependency-window-gate.mjs), its history (${HISTORY}/) and its script check:dependency-window in package.json`
      )
    );
    expect(historyFiles()).toStrictEqual([]);
  });
});

describe("the gate: every history entry is a row (R1)", () => {
  const knipLeft = (instant: string): Readonly<Record<string, unknown>> =>
    entryOf(KNIP, instant, LEAVE_KNIP);
  const fridayRow = (): void => writeRow(FRIDAY_FILE, makeRow({ updates: [knipLeft(FRIDAY_ROW)] }));
  const at = (file: string): string => `${HISTORY}/${file}`;
  /** What R1 says of a row whose text is not the one `--record` writes for its content. */
  const notWritten = (line: number): string =>
    `is not in the form --record writes for what it holds, from line ${String(line)}: a repeated key, another order, other spacing or another byte is never read`;

  it.each<[string, () => void, readonly string[]]>([
    [
      "a forged days",
      () => writeRow(FRIDAY_FILE, makeRow({ updates: [{ ...knipLeft(FRIDAY_ROW), days: 6 }] })),
      [`R1 ${at(FRIDAY_FILE)}: knip counts 6 days, but floor((instant − maturedAt) / 1 day) is 7`],
    ],
    [
      "a file date that is not its instant's day",
      () => writeRow("2026-12-10-window.json", makeRow({ updates: [knipLeft(FRIDAY_ROW)] })),
      [
        `R1 ${at("2026-12-10-window.json")}: is dated 2026-12-10 by its name, but its instant ${FRIDAY_ROW} falls on 2026-12-11 (UTC)`,
      ],
    ],
    [
      "both taken and left",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({ updates: [{ ...knipLeft(FRIDAY_ROW), taken: { pull: 1092 } }] })
        ),
      [`R1 ${at(FRIDAY_FILE)}: knip is both taken and left: an update has one decision`],
    ],
    [
      "neither taken nor left",
      () => writeRow(FRIDAY_FILE, makeRow({ updates: [measuredEntry(KNIP, FRIDAY_ROW)] })),
      [`R1 ${at(FRIDAY_FILE)}: knip is neither taken nor left: an update has one decision`],
    ],
    [
      "a supersedes that names another week's row",
      () => {
        writeRow("2026-12-04-window.json", makeRow({ instant: "2026-12-04T10:00:00.000Z" }));
        writeRow(
          FRIDAY_FILE,
          makeRow({
            supersedes: "2026-12-04-window.json",
            reason: "restates the window",
            updates: [knipLeft(FRIDAY_ROW)],
          })
        );
      },
      [
        `R1 ${at(FRIDAY_FILE)}: supersedes 2026-12-04-window.json, a row of the week opened ${PREVIOUS_TUESDAY}: a correction stays in the week it corrects`,
      ],
    ],
    [
      "two rows standing for one week",
      () => {
        writeRow(
          "2026-12-10-window.json",
          makeRow({
            instant: "2026-12-10T09:00:00.000Z",
            updates: [knipLeft("2026-12-10T09:00:00.000Z")],
          })
        );
        fridayRow();
      },
      [
        `R1 the week opened ${TUESDAY} has 2 rows nothing supersedes, ${at("2026-12-10-window.json")} and ${at(FRIDAY_FILE)}: a correction names the row it supersedes`,
      ],
    ],
    [
      "an unknown field",
      () =>
        write(
          at(FRIDAY_FILE),
          JSON.stringify({ ...makeRow({ updates: [knipLeft(FRIDAY_ROW)] }), note: "trusted" })
        ),
      [
        `R1 ${at(FRIDAY_FILE)}: has the keys version, instant, updates, note, not version, instant, updates, or version, instant, supersedes, reason, updates for a correction`,
      ],
    ],
    [
      "a file that is not JSON",
      () => write(at(FRIDAY_FILE), "{ version: 1 }\n"),
      [`R1 ${at(FRIDAY_FILE)}: is not JSON`],
    ],
    [
      "another version",
      () => writeRow(FRIDAY_FILE, makeRow({ version: 2, updates: [knipLeft(FRIDAY_ROW)] })),
      [`R1 ${at(FRIDAY_FILE)}: is version 2, not 1`],
    ],
    [
      "names out of order",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({
            updates: [knipLeft(FRIDAY_ROW), entryOf(ESLINT, FRIDAY_ROW, LEAVE_HELD_ESLINT)],
          })
        ),
      [
        `R1 ${at(FRIDAY_FILE)}: lists knip before eslint: updates are sorted by name, each name once`,
      ],
    ],
    [
      "a name listed twice",
      () =>
        writeRow(FRIDAY_FILE, makeRow({ updates: [knipLeft(FRIDAY_ROW), knipLeft(FRIDAY_ROW)] })),
      [`R1 ${at(FRIDAY_FILE)}: lists knip twice: updates are sorted by name, each name once`],
    ],
    [
      "an empty reason",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, { left: { reason: " " } })] })
        ),
      [`R1 ${at(FRIDAY_FILE)}: knip is left with an empty reason`],
    ],
    [
      "a pull that is no positive integer",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({ updates: [entryOf(KNIP, FRIDAY_ROW, { taken: { pull: 0 } })] })
        ),
      [
        `R1 ${at(FRIDAY_FILE)}: knip is taken by {"pull":0}: taken holds one pull request, a positive integer`,
      ],
    ],
    [
      "a maturedAt after the instant",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({
            updates: [{ ...knipLeft(FRIDAY_ROW), maturedAt: "2026-12-12T08:00:00.000Z", days: -1 }],
          })
        ),
      [`R1 ${at(FRIDAY_FILE)}: knip matured at 2026-12-12T08:00:00.000Z, after the row's instant`],
    ],
    [
      "a supersedes that names no row",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({
            supersedes: WEDNESDAY_FILE,
            reason: "restates the window",
            updates: [knipLeft(FRIDAY_ROW)],
          })
        ),
      [`R1 ${at(FRIDAY_FILE)}: supersedes ${WEDNESDAY_FILE}, which is no row of the history`],
    ],
    [
      "a supersedes that names itself",
      () =>
        writeRow(
          FRIDAY_FILE,
          makeRow({
            supersedes: FRIDAY_FILE,
            reason: "restates the window",
            updates: [knipLeft(FRIDAY_ROW)],
          })
        ),
      [`R1 ${at(FRIDAY_FILE)}: supersedes itself`],
    ],
    [
      "a supersedes that names a later row",
      () => {
        writeRow(
          "2026-12-10-window.json",
          makeRow({
            instant: "2026-12-10T09:00:00.000Z",
            supersedes: FRIDAY_FILE,
            reason: "restates the window",
            updates: [knipLeft("2026-12-10T09:00:00.000Z")],
          })
        );
        fridayRow();
      },
      [`R1 ${at("2026-12-10-window.json")}: supersedes ${FRIDAY_FILE}, a row later than itself`],
    ],
    [
      "a row superseded twice",
      () => {
        writeRow(
          "2026-12-10-window.json",
          makeRow({
            instant: "2026-12-10T09:00:00.000Z",
            updates: [knipLeft("2026-12-10T09:00:00.000Z")],
          })
        );
        const correction = {
          supersedes: "2026-12-10-window.json",
          reason: "restates the window",
        };
        writeRow(FRIDAY_FILE, makeRow({ ...correction, updates: [knipLeft(FRIDAY_ROW)] }));
        writeRow(
          "2026-12-11-window-2.json",
          makeRow({
            ...correction,
            instant: "2026-12-11T10:00:00.000Z",
            updates: [knipLeft("2026-12-11T10:00:00.000Z")],
          })
        );
      },
      [
        `R1 ${at("2026-12-10-window.json")}: is superseded by ${at("2026-12-11-window-2.json")} and ${at(FRIDAY_FILE)}: a row is superseded at most once`,
        `R1 the week opened ${TUESDAY} has 2 rows nothing supersedes, ${at("2026-12-11-window-2.json")} and ${at(FRIDAY_FILE)}: a correction names the row it supersedes`,
      ],
    ],
    [
      "a file not named as a row",
      () => {
        fridayRow();
        write(at("notes.md"), "a note\n");
      },
      [
        `R1 ${at("notes.md")}: is not named <YYYY-MM-DD>-window[-<n>].json, so it is no row of the history`,
      ],
    ],
    [
      "a directory named as a row",
      () => {
        fridayRow();
        mkdirSync(path.join(root, HISTORY, "2026-12-11-window-2.json"));
      },
      [
        `R1 ${at("2026-12-11-window-2.json")}: is not a regular file, so it is no row of the history`,
      ],
    ],
    [
      "a repeated key",
      () =>
        write(
          at(FRIDAY_FILE),
          rowText(makeRow({ updates: [knipLeft(FRIDAY_ROW)] })).replace(
            '"updates": [',
            '"updates": [],\n  "updates": ['
          )
        ),
      [`R1 ${at(FRIDAY_FILE)}: ${notWritten(4)}`],
    ],
    [
      "a reordered key",
      () =>
        write(
          at(FRIDAY_FILE),
          `${JSON.stringify({ instant: FRIDAY_ROW, version: 1, updates: [knipLeft(FRIDAY_ROW)] }, null, 2)}\n`
        ),
      [
        `R1 ${at(FRIDAY_FILE)}: has the keys instant, version, updates, not version, instant, updates, or version, instant, supersedes, reason, updates for a correction`,
      ],
    ],
    [
      "other indentation",
      () =>
        write(
          at(FRIDAY_FILE),
          `${JSON.stringify(makeRow({ updates: [knipLeft(FRIDAY_ROW)] }), null, 4)}\n`
        ),
      [`R1 ${at(FRIDAY_FILE)}: ${notWritten(2)}`],
    ],
    [
      "a byte after the final newline",
      () => write(at(FRIDAY_FILE), `${rowText(makeRow({ updates: [knipLeft(FRIDAY_ROW)] }))} `),
      [
        `R1 ${at(FRIDAY_FILE)}: ${notWritten(rowText(makeRow({ updates: [knipLeft(FRIDAY_ROW)] })).split("\n").length)}`,
      ],
    ],
  ])("exits 1 when a history entry is not a row: %s", (_label, plant, expected) => {
    plant();

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(refused(...expected));
  });

  it.each<[string, () => void, string]>([
    [
      "a byte order mark",
      () =>
        write(
          at(FRIDAY_FILE),
          `${String.fromCodePoint(0xfeff)}${rowText(makeRow({ updates: [knipLeft(FRIDAY_ROW)] }))}`
        ),
      `R1 ${at(FRIDAY_FILE)}: is not JSON`,
    ],
    [
      "a byte that is not UTF-8",
      () => {
        const [before = "", after = ""] = rowText(
          makeRow({ updates: [knipLeft(FRIDAY_ROW)] })
        ).split("next week's");
        write(
          at(FRIDAY_FILE),
          Buffer.concat([Buffer.from(before), Buffer.from([0xff]), Buffer.from(after)])
        );
      },
      `R1 ${at(FRIDAY_FILE)}: is not UTF-8 text`,
    ],
  ])("exits 1 when a row's bytes are not UTF-8 JSON text: %s", (_label, plant, expected) => {
    plant();

    const result = gate({ instant: FRIDAY, lags: [KNIP] });

    expect(result).toStrictEqual(refused(expected));
  });
});

describe("the gate: an input it could not read (exit 3)", () => {
  it("exits 3 when the measurement is incomplete", () => {
    const result = gate({ instant: FRIDAY, lags: [KNIP], document: { complete: false } });

    expect(result).toStrictEqual(
      unread(
        `the measurement ${path.join(scratch, "lags.json")} is incomplete (complete: false, not true), so the measurement is not whole and the lags it misses cannot be judged`
      )
    );
  });

  it("exits 3 saying the measurement is incomplete when its keys are right and complete is not true", () => {
    const result = gate({ instant: FRIDAY, lags: [KNIP], document: { complete: "yes" } });

    expect(result).toStrictEqual(
      unread(
        `the measurement ${path.join(scratch, "lags.json")} is incomplete (complete: "yes", not true), so the measurement is not whole and the lags it misses cannot be judged`
      )
    );
  });

  it("exits 3 naming both key lists when the measurement holds another key than the holds gate's document", () => {
    const result = gate({ instant: FRIDAY, lags: [KNIP], document: { note: "by hand" } });

    expect(result).toStrictEqual(
      unread(
        `the measurement ${path.join(scratch, "lags.json")} is not the holds gate's document: it holds version, instant, complete, packages, note, not version, instant, complete, packages`
      )
    );
  });

  it("exits 3 when the measurement does not exist", () => {
    const missing = path.join(scratch, "no-measurement.json");

    const result = run(["--root", root, "--instant", FRIDAY, "--lags", missing]);

    expect(result).toStrictEqual(unread(`the measurement ${missing} could not be read (ENOENT)`));
  });

  it("exits 3, and leaves no scratch behind, when the holds gate writes no document", () => {
    git("init", "--quiet", "--initial-branch=main");
    const scratchTemporary = path.join(scratch, "tmp");
    mkdirSync(scratchTemporary);

    const result = run(["--root", root, "--instant", FRIDAY], { TMPDIR: scratchTemporary });

    expect(result.status).toBe(3);
    expect(result.stderr.split("\n")[0]).toBe(
      `${PREFIX}the holds gate wrote no document (exit 1), so nothing was measured`
    );
    expect(readdirSync(scratchTemporary)).toStrictEqual([]);
  });

  it("exits 3 when the open listing fills its page", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );
    const page = Array.from({ length: 100 }, (_unused, index) => 1001 + index);

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], pulls: page });

    expect(result).toStrictEqual(
      unread(
        `the open pull requests ${path.join(scratch, "pulls.json")} fill the page of 100, so an open pull request could lie past it`
      )
    );
  });

  it("exits 3 when the base does not resolve", () => {
    commitBase();

    const result = gate({ instant: WEDNESDAY, lags: [KNIP], args: ["--base", "no-such-ref"] });

    expect(result).toStrictEqual(unread("the base no-such-ref does not resolve to a commit"));
  });

  it("exits 3 when the measurement is not version 1", () => {
    const result = gate({ instant: FRIDAY, lags: [KNIP], document: { version: 2 } });

    expect(result).toStrictEqual(
      unread(`the measurement ${path.join(scratch, "lags.json")} is not version 1`)
    );
  });

  it("exits 3 when the open listing cannot be read from GitHub", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );
    const bin = failingGh("");

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], environment: withGh(bin) });

    expect(result).toStrictEqual(
      unread("GitHub's open pull requests could not be listed: gh exited 1")
    );
  });

  it("passes on one line of what gh prints on stderr, its control characters escaped, cut at 200 characters", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );
    const bin = failingGh(`gh: \u001b[31mHTTP 502\u001b[0m ${"x".repeat(300)}\nsecond line\n`);

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], environment: withGh(bin) });

    expect(result).toStrictEqual(
      unread(
        `GitHub's open pull requests could not be listed: gh: \\u001b[31mHTTP 502\\u001b[0m ${"x".repeat(178)}…`
      )
    );
  });

  it("exits 3 when the holds gate measures at another instant than the one it was given", () => {
    const script = gateBeside(
      [
        'import { writeFileSync } from "node:fs";',
        "const argv = process.argv.slice(2);",
        'const asked = Date.parse(argv[argv.indexOf("--instant") + 1] ?? "");',
        "const instant = new Date(asked + 1000).toISOString();",
        "const document = { version: 1, instant, complete: true, packages: [] };",
        'writeFileSync(argv[argv.indexOf("--json") + 1] ?? "", JSON.stringify(document));',
        "",
      ].join("\n")
    );

    const result = run(["--root", root, "--instant", FRIDAY], {}, script);

    expect(result).toStrictEqual(
      unread(`the holds gate measured at 2026-12-11T12:00:01.000Z, not at ${FRIDAY}`)
    );
  });

  it("exits 3 when an entry of the open listing has no number", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );
    const pulls = path.join(scratch, "pulls-without-number.json");
    writeFileSync(pulls, JSON.stringify([{ number: 1091 }, { title: "a pull request" }]));

    const result = gate({ instant: FRIDAY, lags: [AUTOCANNON], args: ["--pulls", pulls] });

    expect(result).toStrictEqual(
      unread(`the open pull requests ${pulls} hold an entry with no number`)
    );
  });
});

describe("a red rule and an input it could not read", () => {
  it("exits 1 when a rule is red and an input could not be read, naming both", () => {
    const lastWindow = makeLag({
      name: "jscpd",
      installed: "5.4.3",
      target: "5.5.0",
      maturedAt: "2026-11-05T00:00:00.000Z",
    });
    const previousRow = "2026-12-04T10:00:00.000Z";
    writeRow(
      "2026-12-04-window.json",
      makeRow({
        instant: previousRow,
        updates: [entryOf(lastWindow, previousRow, { taken: { pull: 1091 } })],
      })
    );
    const missing = path.join(scratch, "no-pulls.json");

    const result = gate({ instant: FRIDAY, lags: [lastWindow], args: ["--pulls", missing] });

    expect(result).toStrictEqual(
      refused(
        `R3 the week opened ${TUESDAY} reached its deadline ${THURSDAY} with jscpd due at its opening and no row dated inside it: run the window and record it (node scripts/testing/dependency-window-gate.mjs --record)`,
        `the open pull requests ${missing} could not be read (ENOENT)`
      )
    );
  });

  it("exits 1 when a row is dated after the instant and the measurement cannot be read, naming both", () => {
    const future = "2026-12-12T10:00:00.000Z";
    writeRow("2026-12-12-window.json", makeRow({ instant: future }));
    const missing = path.join(scratch, "no-lags.json");

    const result = run(["--root", root, "--instant", FRIDAY, "--lags", missing]);

    expect(result).toStrictEqual(
      refused(
        `R2 ${HISTORY}/2026-12-12-window.json: its instant ${future} is after now, ${FRIDAY}: a row is never dated in the future`,
        `the measurement ${missing} could not be read (ENOENT)`
      )
    );
  });

  it("refuses to record over a row dated after the instant when the measurement cannot be read, naming both", () => {
    const future = "2026-12-12T10:00:00.000Z";
    writeRow("2026-12-12-window.json", makeRow({ instant: future }));
    const missing = path.join(scratch, "no-lags.json");

    const result = run(["--root", root, "--instant", FRIDAY, "--lags", missing, "--record"]);

    expect(result).toStrictEqual(
      refused(
        `R2 ${HISTORY}/2026-12-12-window.json: its instant ${future} is after now, ${FRIDAY}: a row is never dated in the future`,
        `the measurement ${missing} could not be read (ENOENT)`
      )
    );
    expect(readdirSync(path.join(root, HISTORY))).toStrictEqual(["2026-12-12-window.json"]);
  });
});

describe("the command line (exit 2)", () => {
  it.each<[string, (lags: string) => readonly string[], (lags: string) => string]>([
    [
      "without --instant",
      (lags) => ["--lags", lags],
      () => "--lags needs --instant, the instant its measurement was taken at",
    ],
    [
      "with another instant",
      (lags) => ["--lags", lags, "--instant", FRIDAY],
      (lags) =>
        `--lags ${lags} was measured at ${THURSDAY}, not at --instant ${FRIDAY}: a stale measurement is never read`,
    ],
  ])(
    "exits 2 when --lags comes without --instant, or with another instant: %s",
    (_label, args, problem) => {
      const lags = writeLags(THURSDAY, [KNIP]);

      const result = run(["--root", root, ...args(lags)]);

      expect(result).toStrictEqual(usage(problem(lags)));
    }
  );

  it("exits 2 on an unknown flag", () => {
    const result = run(["--root", root, "--frobnicate"]);

    expect(result).toStrictEqual(usage("--frobnicate is not a flag of this command"));
  });

  it.each<[string, readonly string[], string]>([
    ["--take without --record", ["--take", "knip=1092"], "--take belongs to --record"],
    [
      "--supersedes without --reason",
      ["--record", "--supersedes", "2026-12-08-window.json"],
      "--supersedes and --reason go together",
    ],
    [
      "--base with --record",
      ["--record", "--base", "main"],
      "--base belongs to the gate, not to --record",
    ],
    [
      "a pull request that is no positive integer",
      ["--record", "--take", "knip=0"],
      "--take knip=0 is not <name>=<pull>, the pull request a positive integer",
    ],
    [
      "a --leave with no reason",
      ["--record", "--leave", "knip="],
      "--leave knip= is not <name>=<reason>",
    ],
    [
      "--supersedes naming a path rather than a row",
      ["--record", "--supersedes", "../../outside.json", "--reason", "restates"],
      "--supersedes ../../outside.json is not the file name of a row, <YYYY-MM-DD>-window[-<n>].json",
    ],
    [
      "one lag both taken and left",
      ["--record", "--take", "knip=1092", "--leave", "knip=later"],
      "knip is named by --take and by --leave: a lag has one decision",
    ],
    [
      "an --instant with no zone",
      ["--instant", "2026-12-10T00:00:00"],
      "--instant 2026-12-10T00:00:00 is not an instant in UTC, <YYYY-MM-DD>T<hh:mm:ss>[.<ms>]Z",
    ],
    ["a flag given twice", ["--instant", FRIDAY, "--instant", FRIDAY], "--instant is given twice"],
    ["a flag with no value", ["--instant"], "--instant needs a value"],
    [
      "a newline in a --take name",
      ["--record", "--take", "kn\nip=1092"],
      "--take kn\\u000aip=1092: a package name holds no control character",
    ],
    [
      "a tab in a --leave name",
      ["--record", "--leave", "kn\tip=goes later"],
      "--leave kn\\u0009ip=goes later: a package name holds no control character",
    ],
    [
      "an escape in a --take name",
      ["--record", "--take", "\u001b[2Jknip=1092"],
      "--take \\u001b[2Jknip=1092: a package name holds no control character",
    ],
  ])(
    "exits 2 on a malformed command line, echoing no control character raw: %s",
    (_label, args, problem) => {
      const result = run(["--root", root, ...args]);

      expect(result).toStrictEqual(usage(problem));
    }
  );
});

describe("what the command trusts", () => {
  it("writes its row and nothing else, a reason with shell and path characters kept as text", () => {
    const reason = "$(touch pwned); `id` ../../../outside.json";
    const lags = writeLags(WEDNESDAY, [KNIP]);
    const before = readdirSync(scratch, { recursive: true, encoding: "utf8" }).sort();

    const result = run([
      "--record",
      "--root",
      root,
      "--instant",
      WEDNESDAY,
      "--lags",
      lags,
      "--leave",
      `knip=${reason}`,
    ]);

    expect(result).toStrictEqual(recorded(WEDNESDAY_FILE, "0 taken, 1 left (0 held)"));
    expect(readdirSync(scratch, { recursive: true, encoding: "utf8" }).sort()).toStrictEqual(
      [
        ...before,
        "root/scripts",
        "root/scripts/testing",
        `root/${HISTORY}`,
        `root/${HISTORY}/${WEDNESDAY_FILE}`,
      ].sort()
    );
    expect(readRow(WEDNESDAY_FILE)).toBe(
      rowText(
        makeRow({ instant: WEDNESDAY, updates: [entryOf(KNIP, WEDNESDAY, { left: { reason } })] })
      )
    );
  });
});

describe("where the command runs and what it prints", () => {
  /** A `gh` of the case's own that logs each call's arguments and working directory. */
  const ghLoggingWhere = (answer: string): string => {
    const bin = path.join(scratch, "bin");
    mkdirSync(bin);
    writeFileSync(
      path.join(bin, "gh"),
      [
        `#!${process.execPath}`,
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        'fs.appendFileSync(path.join(__dirname, "calls.log"), JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd() }) + "\\n");',
        `process.stdout.write(${JSON.stringify(answer)});`,
      ].join("\n"),
      { mode: 0o755 }
    );
    return bin;
  };

  it("lists the open pull requests with the root as gh's working directory, wherever the gate is started", () => {
    writeRow(
      FRIDAY_FILE,
      makeRow({ updates: [entryOf(AUTOCANNON, FRIDAY_ROW, { taken: { pull: 1091 } })] })
    );
    const bin = ghLoggingWhere(JSON.stringify([{ number: 1091 }]));
    const elsewhere = path.join(scratch, "elsewhere");
    mkdirSync(elsewhere);

    const started = spawnSync(
      process.execPath,
      [GATE_SCRIPT, "--root", root, "--instant", FRIDAY, "--lags", writeLags(FRIDAY, [AUTOCANNON])],
      {
        cwd: elsewhere,
        encoding: "utf8",
        env: { ...process.env, FITNESS_BASE_REF: "", ...withGh(bin) },
      }
    );

    expect({
      status: started.status,
      stdout: started.stdout,
      stderr: started.stderr,
    }).toStrictEqual(passed(THIS_WEEK, { measured: 1, due: 1 }, FRIDAY_FILE));
    expect(callsOf(bin)).toBe(
      `${JSON.stringify({
        args: [
          "api",
          "repos/{owner}/{repo}/pulls?state=open&per_page=100",
          "--jq",
          "map({number})",
        ],
        cwd: root,
      })}\n`
    );
  });

  it("refuses a --take name that holds a directional formatting character, printing it escaped", () => {
    const lags = writeLags(FRIDAY, [KNIP]);
    const bin = fakeGh("[]");

    const result = run(
      [
        "--root",
        root,
        "--instant",
        FRIDAY,
        "--lags",
        lags,
        "--record",
        "--take",
        "kn\u202eip=1092",
      ],
      withGh(bin)
    );

    expect(result).toStrictEqual(
      usage("--take kn\\u202eip=1092: a package name holds no control character")
    );
    expect(callsOf(bin)).toBe("");
  });
});

describe("step #59 of the fitness workflow", () => {
  /** The `run: |` body of the step named `#59 …` in `.github/workflows/fitness.yml`, unindented. */
  const stepBody = (): string => {
    const all = readFileSync(path.join(REPO_ROOT, ".github/workflows/fitness.yml"), "utf8").split(
      "\n"
    );
    const named = all.findIndex((line) => /^\s*- name: "#59 /.test(line));
    const opened = all.findIndex((line, at) => at > named && /^\s*run: \|$/.test(line));
    const keyIndent = (all[opened] ?? "").length - (all[opened] ?? "").trimStart().length;
    const body: string[] = [];
    for (const line of all.slice(opened + 1)) {
      if (line.trim() !== "" && line.length - line.trimStart().length <= keyIndent) break;
      body.push(line);
    }
    const indent = Math.min(
      ...body
        .filter((line) => line.trim() !== "")
        .map((line) => line.length - line.trimStart().length)
    );
    return body.map((line) => line.slice(indent)).join("\n");
  };

  interface StepRun extends Run {
    /** The calls of `pnpm` and `sleep` the body made, in order. */
    readonly calls: string;
  }

  /**
   * Runs the step's body in the root, a git repository with no remote, with a `pnpm` that runs
   * the real gate on the root at `instant` with the measurement of `lags`, and a `sleep` that only
   * logs. Both log each call.
   */
  const runStep = (
    instant: string,
    lags: readonly Lag[],
    options: { readonly base?: string; readonly document?: Readonly<Record<string, unknown>> } = {}
  ): StepRun => {
    git("init", "--quiet", "--initial-branch=main");
    const stubs = path.join(scratch, "stubs");
    mkdirSync(stubs);
    const calls = path.join(scratch, "step-calls.log");
    const measurement = writeLags(instant, lags, options.document);
    writeFileSync(
      path.join(stubs, "pnpm"),
      [
        "#!/bin/sh",
        `echo "pnpm $*" >> ${JSON.stringify(calls)}`,
        '[ "$1" = check:dependency-window ] || exit 99',
        `exec ${JSON.stringify(process.execPath)} ${JSON.stringify(GATE_SCRIPT)} --root ${JSON.stringify(root)} --instant ${instant} --lags ${JSON.stringify(measurement)}`,
        "",
      ].join("\n"),
      { mode: 0o755 }
    );
    writeFileSync(
      path.join(stubs, "sleep"),
      `#!/bin/sh\necho "sleep $*" >> ${JSON.stringify(calls)}\n`,
      {
        mode: 0o755,
      }
    );
    // No startup file: one that moves PATH would put another program ahead of a stub.
    const result = spawnSync("bash", ["--norc", "--noprofile", "-c", stepBody()], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...gitEnvironment(),
        PATH: `${stubs}:/usr/bin:/bin`,
        HOME: scratch,
        FITNESS_BASE_REF: options.base ?? "",
      },
    });
    let logged = "";
    try {
      logged = readFileSync(calls, "utf8");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    return {
      status: result.status ?? -1,
      stdout: result.stdout,
      stderr: result.stderr,
      calls: logged,
    };
  };

  it("exits 1 on a row dated after now", () => {
    writeRow("2026-12-10-window.json", makeRow({ instant: THURSDAY_NOON }));

    const result = runStep(WEDNESDAY, [KNIP]);

    expect(result.status).toBe(1);
    expect(result.calls).toBe(lines("pnpm check:dependency-window"));
    expect(result.stdout).toContain("::error title=Fitness #59 violation::");
  });

  it("exits 1 at the week's deadline with a due lag and no row, and 0 one millisecond before", () => {
    const late = runStep(THURSDAY, [KNIP]);
    rmSync(path.join(scratch, "stubs"), { recursive: true, force: true });
    rmSync(path.join(scratch, "step-calls.log"), { force: true });
    const onTime = runStep(BEFORE_THURSDAY, [KNIP]);

    expect([late.status, onTime.status]).toStrictEqual([1, 0]);
    expect(late.stderr).toContain(`${PREFIX}R3 the week opened ${TUESDAY} reached its deadline`);
    expect(onTime.stdout).toContain(`${PREFIX}PASS`);
  });

  it("exits 1 after three fetch attempts when the base does not resolve, and runs no gate", () => {
    const result = runStep(WEDNESDAY, [KNIP], { base: "0123456789abcdef0123456789abcdef01234567" });

    expect(result.status).toBe(1);
    expect(result.calls).toBe(lines("sleep 3", "sleep 6"));
    expect(result.stdout).toContain(
      "::error title=Fitness #59 violation::The pull request's base did not resolve"
    );
  });

  it("retries an incomplete measurement three times, 30 s then 60 s apart, then exits 3", () => {
    const result = runStep(WEDNESDAY, [KNIP], { document: { complete: false } });

    expect(result.status).toBe(3);
    expect(result.calls).toBe(
      lines(
        "pnpm check:dependency-window",
        "sleep 30",
        "pnpm check:dependency-window",
        "sleep 60",
        "pnpm check:dependency-window"
      )
    );
    expect(result.stdout).toContain("::error title=Fitness #59 could not measure::");
  });
});
