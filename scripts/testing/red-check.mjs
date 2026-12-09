// @ts-check
/**
 * @file red-check.mjs
 * @description The clock-driven gates in one command (`pnpm check:red`): the five gates that a tree
 *   nobody changes can still turn red, because an advisory, a release or the calendar moves. It
 *   runs each gate as a process, in this order, from the root of the checkout it lives in, and
 *   prints one line each, `<gate><TAB><GREEN|RED|UNMEASURED><TAB><detail>`, the detail opening with
 *   how the gate ended; then one summary line that names the red and the unmeasured gates, the
 *   instant and the commit, with `(not origin/main)` when `HEAD` is not the local `origin/main`. A
 *   gate is GREEN only on its own evidence that it measured: a clean report, a complete document,
 *   or the line it prints when it passes.
 *   - `audit`: `pnpm audit --audit-level moderate --json`, read by `classifyAudit`
 *     (`lib/audit-report.mjs`): GREEN when the report's `advisories` map is empty and pnpm exited
 *     0, RED when the map holds an advisory, naming at most `ADVISORIES_NAMED` (10) of them and then
 *     how many more there are, UNMEASURED for anything else.
 *   - `holds`: `node scripts/testing/holds-gate.mjs --json <path>`, the path inside a directory made
 *     for the run and removed after it, since a run of that gate that measures nothing leaves the
 *     path as it was (`lib/holds-measurement.mjs`, which the window gate shares). Its document is
 *     read by the one strict parser of it, and every lag must be named as an npm package. GREEN on
 *     exit 0 and RED on exit 1, each with a complete document, the red naming each undocumented
 *     lag; no document, a document the parser refuses, a lag of another name or another exit is
 *     UNMEASURED.
 *   - `watchlist`: `node scripts/testing/maturity-watchlist.mjs --check`: GREEN on exit 0 with the
 *     line `maturity-watchlist: <n> entries, all valid` on stdout; RED on exit 1.
 *   - `dedupe`: `pnpm dedupe --check --loglevel=error`, with pnpm's default cache
 *     (`XDG_CACHE_HOME`) and its `cacheDir` setting (`pnpm_config_cache_dir` and
 *     `PNPM_CONFIG_CACHE_DIR`, which win over the default, the second over the first) all
 *     naming an empty directory made for the run under the system's temporary
 *     directory and removed after it, so pnpm fetches the registry's metadata as CI's job does: on
 *     a machine's own cache the check passes a lockfile that lacks a deprecation the registry
 *     added after the cache was filled, and that lockfile fails in CI. Exit 0 GREEN; a non-zero
 *     exit whose output holds `ERR_PNPM_DEDUPE_CHECK_ISSUES` RED; any other failure UNMEASURED. A
 *     run that leaves nothing in that directory read another cache, whatever moved it there, and
 *     is UNMEASURED on either exit.
 *   - `window`: `node scripts/testing/dependency-window-gate.mjs`: GREEN on exit 0 with the line
 *     `dependency-window-gate: PASS` on stdout; RED on exit 1 (that gate exits 1 whenever a rule is
 *     red, even beside an input it could not read).
 *   The watchlist and the window gate are read by their exit code: a pass line is matched whole,
 *   anchored, and only on stdout, so exit 0 without it is UNMEASURED, as is any code but 0 and 1;
 *   the detail of a red or an unmeasured one carries the first line the gate printed on stderr,
 *   where both print their verdicts, cut at 200 characters. A gate that cannot be started, is
 *   killed, runs past `GATE_LIMITS.timeoutMs` (10 minutes) or prints more than
 *   `GATE_LIMITS.maxBuffer` (64 MiB) on one stream is UNMEASURED, and its detail says which. Each
 *   gate is the file beside this one, or `pnpm` from `PATH`, started from an argument array with
 *   no shell, in the root, without any variable git reads as local to another repository
 *   (`lib/git-environment.mjs`). No flag or variable of this command skips or replaces a gate, and
 *   none reaches one: `--gate` chooses which gate runs, never how, `--instant` dates the report
 *   alone, and every gate reads its own clock. `readExitCodeGate` takes its bounds as a parameter
 *   that exists for the suite alone: its default is `GATE_LIMITS`, the command line never sets it,
 *   and a bound reached makes a gate UNMEASURED, never GREEN.
 *
 *   EXIT CODES. 0 every gate GREEN; 1 at least one RED; 3 no RED and at least one UNMEASURED, or,
 *   under `--remind`, a GitHub call that failed or a listing it refused; 2 a usage error, which runs
 *   no gate. A gate that could not be measured is never counted GREEN and never opens an issue. A
 *   run that fails on its own exits 3, never 1.
 *
 *   ONE GATE. `--gate <name>`, the name one of the five, runs that gate alone and reads it as a run
 *   of all five reads it, so a caller that runs the other gates as steps of its own still reads
 *   this one as CI's job does, `dedupe` on an empty cache above all. It prints that gate's line and
 *   the summary, whose red and unmeasured gates are that one or none, and exits by EXIT CODES over
 *   it; it writes no state file, lists no pull request and keeps no issue, so it is refused beside
 *   `--remind` and `--state`.
 *
 *   A LOCAL RUN (neither `--remind` nor `--gate`) also lists the open pull requests in one call,
 *   the window gate's listing (`lib/open-pulls.mjs`) asking each pull request's number and author,
 *   and keeps Dependabot's. Then it writes the STATE FILE
 *   `<main checkout>/.claude/state/dependency-window.json`, or the path `--state` names. The main
 *   checkout is found by the rule the repository's hooks follow: the parent of git's common
 *   directory when that directory, its links resolved, is named `.git`, so every linked worktree
 *   writes the same file; else, or when git cannot name it, the root of this checkout. It holds
 *   `{ version: 1, measuredAt, head, onMain, red, unmeasured, lastWindow, held, oldestLag, dependabot }`:
 *   `lastWindow` is the UTC day the latest row of the window gate's history is named for, the
 *   layout both commands read from `lib/window-history.mjs`, or `null`, a history that cannot be
 *   read being named on stderr; `held` counts the lags a hold row names, and `oldestLag`,
 *   `{ name, maturedAt }`, is the earliest-matured lag no hold row names, both `null` when the
 *   holds gate gave no complete document; `dependabot` is `{ open: [<number>...] }` or
 *   `{ unread: <word> }`, the word one of `gh-failed`, `not-json`, `not-a-list`, `full-page`,
 *   `no-number` and `no-author`. Every field is typed (numbers, ISO instants, gate names, npm
 *   package names, fixed words), so no text of GitHub's reaches it. It is written whole: to a
 *   sibling file created with `wx` under a name no other run can predict, renamed onto the target,
 *   which replaces a file or a symbolic link there instead of writing through it. A listing that
 *   fails, a history that cannot be read and a state file that cannot be written are named on
 *   stderr and change no exit code: they are information.
 *
 *   `--remind` writes no state file and lists no pull request. It keeps one issue per RED gate
 *   through `remindIssues` (`lib/issue-reminder.mjs`): the label `clock-gate-red`, the fixed title
 *   `Clock-driven gate red: <gate>`, a body with the gate's detail and the command that reproduces
 *   it, and `Still red on <date>: <detail>` as the day's comment, posted at most once a day. After
 *   it, the label's open issues are listed once (`gh issue list --label clock-gate-red --state open
 *   --json number,title --limit 100`, a full page refused), and each whose title is one of the five
 *   fixed titles and whose gate is GREEN is closed with the comment `Green on <date> at <sha7>`; the
 *   issue of an UNMEASURED gate is left open and uncommented, and no other issue is touched. A
 *   detail reaches an issue inside a Markdown code span whose fence it cannot close, so a name in it
 *   mentions no person or team.
 *
 *   GITHUB. Every call goes through `createGh` of `lib/issue-reminder.mjs`, handed the checkout's
 *   root as `gh`'s working directory, so `gh` reads that checkout's repository wherever the command
 *   was started, and the command's own working directory never moves. The command reads no token
 *   and passes none in an argument: `gh` reads its own from its environment.
 *
 *   OUTPUT. Every line has the control characters, the line and paragraph separators and the
 *   directional formatting characters of what a report, a document, a gate or GitHub carried
 *   escaped (`lib/terminal-text.mjs`), and of what `gh` prints on stderr it passes the first line,
 *   cut at 200 characters.
 *
 *   RESIDUAL LIMITS: (1) a node gate that fails before its own error handling (its file missing, a
 *   syntax error, a module it imports missing) exits 1, which `watchlist` and `window` read as RED:
 *   never GREEN, but a red that is no verdict, which the detail shows, Node's own first line on
 *   stderr; (2) a gate whose pass line changes reads UNMEASURED until this command follows it; (3)
 *   it measures the checkout it runs in, `main` or not, and says which in the summary; (4)
 *   `--instant` dates the report, the state file and the reminder's day, never the gates' clocks,
 *   so a run given one states an instant its gates did not read; (5) `lastWindow` reads the names
 *   of the history's files, not their contents, which the window gate judges; (6) an issue of the
 *   label whose title was changed by hand is never closed by the command; (7) a run killed between
 *   writing the state file's sibling and renaming it leaves the sibling in the state directory; (8)
 *   a state directory that is a symbolic link is written through; (9) `dedupe` fetches the
 *   registry's metadata of every package of the lockfile into its cache directory, some hundreds of
 *   MiB under the system's temporary directory, and a run killed before that gate returns leaves
 *   the directory there.
 *
 *   Usage: `node scripts/testing/red-check.mjs [--state <path>] [--instant <iso>]`, `node
 *   scripts/testing/red-check.mjs --remind [--instant <iso>]` and `node
 *   scripts/testing/red-check.mjs --gate <name> [--instant <iso>]`. `--instant` is an instant in
 *   UTC, `<YYYY-MM-DD>T<hh:mm:ss>[.<ms>]Z`; `--state` names the state file of a local run; `--gate`
 *   names one of `audit`, `holds`, `watchlist`, `dedupe` and `window`. Its exit codes are the ones
 *   EXIT CODES gives.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classifyAudit } from "./lib/audit-report.mjs";
import { gitEnvironment } from "./lib/git-environment.mjs";
import { parseMeasurement, runHoldsGate } from "./lib/holds-measurement.mjs";
import { flagInstant, iso, utcDay } from "./lib/instants.mjs";
import { createGh, fieldsOf, remindIssues } from "./lib/issue-reminder.mjs";
import { isPositiveInteger, openPullsCall, readOpenPulls } from "./lib/open-pulls.mjs";
import { isEntryPoint } from "./lib/script-entry.mjs";
import { codeOf, escapeControls, firstLine, ghFailure } from "./lib/terminal-text.mjs";
import { HISTORY, rowDay } from "./lib/window-history.mjs";

const PREFIX = "red-check: ";
const USAGE = Object.freeze([
  "usage: node scripts/testing/red-check.mjs [--state <path>] [--instant <iso>]",
  "       node scripts/testing/red-check.mjs --remind [--instant <iso>]",
  "       node scripts/testing/red-check.mjs --gate <name> [--instant <iso>]",
]);
/** The exit codes: a red gate wins over one that could not be measured. */
const EXIT = Object.freeze({ GREEN: 0, RED: 1, USAGE: 2, UNMEASURED: 3 });
const VERDICT = Object.freeze({ GREEN: "GREEN", RED: "RED", UNMEASURED: "UNMEASURED" });
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HOLDS_GATE = fileURLToPath(new URL("./holds-gate.mjs", import.meta.url));
/**
 * The bounds every gate runs within. Ten minutes is well above the slowest gate's run, `dedupe`,
 * which fetches the registry's metadata of the whole lockfile into an empty cache and takes
 * between one and a little over two minutes, so a hung network call ends the run instead of
 * holding it; 64 MiB is far above what any gate prints, so a gate past it is a fault, not a
 * report.
 */
export const GATE_LIMITS = Object.freeze({
  timeoutMs: 10 * 60 * 1000,
  maxBuffer: 64 * 1024 * 1024,
});
/** How many advisories a red audit's detail names before it says how many more there are. */
const ADVISORIES_NAMED = 10;
/** An npm package name, the form a name must have to reach the state file. */
const PACKAGE_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/;
/** npm's longest package name. */
const PACKAGE_NAME_LIMIT = 214;
const DEDUPE_ISSUES = "ERR_PNPM_DEDUPE_CHECK_ISSUES";
/** The start of the name of the cache directory a run of `dedupe` is handed. */
const DEDUPE_CACHE_PREFIX = "red-check-dedupe-";
/** The state file's place under the main checkout's root. */
const STATE_FILE = path.join(".claude", "state", "dependency-window.json");
/** The open pull requests, each reduced to its number and its author's login. */
const OPEN_PULLS_CALL = openPullsCall("{number, author: .user.login}");
/** The author GitHub gives every pull request Dependabot opens. */
const DEPENDABOT = "dependabot[bot]";
/**
 * @typedef {object} ExitCodeGate A gate read by its exit code and its pass line.
 * @property {string} name
 * @property {string} file The program it starts.
 * @property {readonly string[]} args
 * @property {RegExp} pass The line, whole, it prints on stdout when it passes.
 */
/**
 * @typedef {Omit<ExitCodeGate, "name">} ExitCodeProgram What starts a gate read by its exit code,
 *   and its pass line; the table of gates gives its name.
 */
/** @type {ExitCodeProgram} */
const WATCHLIST = Object.freeze({
  file: process.execPath,
  args: Object.freeze([
    fileURLToPath(new URL("./maturity-watchlist.mjs", import.meta.url)),
    "--check",
  ]),
  pass: /^maturity-watchlist: \d+ entries, all valid$/,
});
/** @type {ExitCodeProgram} */
const WINDOW = Object.freeze({
  file: process.execPath,
  args: Object.freeze([fileURLToPath(new URL("./dependency-window-gate.mjs", import.meta.url))]),
  pass: /^dependency-window-gate: PASS$/,
});
/** @type {(reading: Reading) => Measured} */
const withoutLags = (reading) => ({ reading, lags: null });
/** The gate whose document the state file's `held` and `oldestLag` are read from. */
const LAGS_GATE = "holds";
/**
 * Each gate, named once, in the order it runs, which its line, the state file's lists and the
 * issues of `--remind` follow: its name, how it is read, and the command that reproduces it on a
 * checkout of `main`.
 * @type {readonly ClockGate[]}
 */
const GATES = Object.freeze([
  {
    name: "audit",
    read: (name, limits) => withoutLags(readAudit(name, limits)),
    reproduce: "pnpm audit --audit-level moderate --json",
  },
  { name: LAGS_GATE, read: readHolds, reproduce: "node scripts/testing/holds-gate.mjs" },
  {
    name: "watchlist",
    read: (name, limits) => withoutLags(readExitCodeGate({ name, ...WATCHLIST }, limits)),
    reproduce: "node scripts/testing/maturity-watchlist.mjs --check",
  },
  {
    name: "dedupe",
    read: (name, limits) => withoutLags(readDedupe(name, limits)),
    reproduce:
      'c="$(mktemp -d)"; XDG_CACHE_HOME="$c" pnpm_config_cache_dir="$c" PNPM_CONFIG_CACHE_DIR="$c" pnpm dedupe --check; rm -rf "$c"',
  },
  {
    name: "window",
    read: (name, limits) => withoutLags(readExitCodeGate({ name, ...WINDOW }, limits)),
    reproduce: "node scripts/testing/dependency-window-gate.mjs",
  },
]);
/** The label of the issues `--remind` keeps, one per red gate. */
const LABEL = Object.freeze({
  name: "clock-gate-red",
  color: "b60205",
  description: "A clock-driven gate that red-check.mjs found red",
});
/** GitHub's largest page of issues: a listing that fills it may leave an issue past it. */
const ISSUE_PAGE = 100;
/** The open issues of the label: a full page is refused, since an issue past it could be missed. */
const OPEN_ISSUES_CALL = Object.freeze([
  "issue",
  "list",
  "--label",
  LABEL.name,
  "--state",
  "open",
  "--json",
  "number,title",
  "--limit",
  String(ISSUE_PAGE),
]);

/** @typedef {"GREEN" | "RED" | "UNMEASURED"} Verdict */
/** @typedef {{ gate: string, verdict: Verdict, detail: string }} Reading */
/** @typedef {{ timeoutMs: number, maxBuffer: number }} Limits */
/** @typedef {import("./lib/holds-measurement.mjs").Lag} Lag */
/**
 * @typedef {object} Measured What reading one gate gave.
 * @property {Reading} reading
 * @property {Lag[] | null} lags The holds gate's lags when its document is complete and names every
 *   lag as an npm package; `null` otherwise, and for every other gate.
 */
/**
 * @typedef {object} ClockGate One of the gates the clock can turn red.
 * @property {string} name Its name, on its line, in the state file and in its issue's title.
 * @property {(name: string, limits: Limits) => Measured} read Runs it once and reads it.
 * @property {string} reproduce The command that reproduces it on a checkout of `main`.
 */
/** @typedef {import("node:child_process").SpawnSyncReturns<string>} Ran */
/** @typedef {import("./lib/issue-reminder.mjs").Gh} Gh */
/**
 * @typedef {object} Options
 * @property {number} now The instant the run is dated with, in epoch milliseconds.
 * @property {boolean} remind Whether the run keeps the issues of the red gates.
 * @property {string | undefined} state The state file `--state` names.
 * @property {string | undefined} gate The one gate `--gate` names.
 */
/**
 * @typedef {{ open: number[] } | { unread: string, why: string }} Dependabot The state file's
 *   `dependabot` field, whose `unread` is the fixed word of why the listing was not read, with
 *   `why`, the end of the line stderr carries.
 */
/** @typedef {{ exitCode: number, stdout: string[], stderr: string[] }} Outcome */

/**
 * @description Reads the command line: `--remind` takes no value, `--state`, `--instant` and
 *   `--gate` take one each, each flag is given at most once, `--state` never beside `--remind`,
 *   `--gate` beside neither and only with the name of a gate of the table, and every other argument
 *   is refused, so no argument can skip or replace a gate.
 * @param {readonly string[]} argv The arguments after the script.
 * @returns {{ options: Options } | { problem: string }}
 */
function parseArguments(argv) {
  /** @type {Map<string, string>} */
  const values = new Map();
  let remind = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    if (flag === "--remind") {
      if (remind) return { problem: "--remind is given twice" };
      remind = true;
      continue;
    }
    if (flag !== "--state" && flag !== "--instant" && flag !== "--gate") {
      return { problem: `${flag} is not a flag of this command` };
    }
    const value = argv[index + 1];
    if (value === undefined || value === "" || value.startsWith("--")) {
      return { problem: `${flag} needs a value` };
    }
    if (values.has(flag)) return { problem: `${flag} is given twice` };
    values.set(flag, value);
    index += 1;
  }
  const instant = values.get("--instant");
  const now = instant === undefined ? Date.now() : flagInstant(instant);
  if (now === null) {
    return {
      problem: `--instant ${String(instant)} is not an instant in UTC, <YYYY-MM-DD>T<hh:mm:ss>[.<ms>]Z`,
    };
  }
  const state = values.get("--state");
  const gate = values.get("--gate");
  if (gate !== undefined && !GATES.some((entry) => entry.name === gate)) {
    return {
      problem: `--gate ${gate} names no gate: one of ${GATES.map((entry) => entry.name).join(", ")}`,
    };
  }
  if (gate !== undefined && (remind || state !== undefined)) {
    return { problem: "--gate runs one gate alone, beside neither --remind nor --state" };
  }
  if (remind && state !== undefined) {
    return { problem: "--state belongs to a local run: --remind writes no state file" };
  }
  return {
    options: { now, remind, state: state === undefined ? undefined : path.resolve(state), gate },
  };
}

/**
 * @description Starts one program in the root, from an argument array and with no shell, without
 *   the variables git reads as local to another repository, within the bounds.
 * @param {string} file
 * @param {readonly string[]} args
 * @param {Limits} limits
 * @param {Readonly<Record<string, string>>} [environment] Variables the program is started with
 *   over the command's own.
 * @returns {Ran}
 */
function start(file, args, limits, environment = {}) {
  return spawnSync(file, [...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...gitEnvironment(process.env), ...environment },
    maxBuffer: limits.maxBuffer,
    timeout: limits.timeoutMs,
  });
}

/**
 * @param {Ran} ran
 * @param {Limits} limits
 * @returns {string} How the program ended: its exit code, the signal that killed it, the bound it
 *   reached, or why it could not start.
 */
function endOf(ran, limits) {
  if (ran.error !== undefined) {
    const code = codeOf(ran.error);
    if (code === "ETIMEDOUT") return `stopped after ${String(limits.timeoutMs / 1000)} s`;
    if (code === "ENOBUFS") {
      return `printed more than ${String(limits.maxBuffer)} bytes on one stream, more than the command reads (ENOBUFS)`;
    }
    return `could not be started (${code})`;
  }
  if (ran.status === null) return `killed by ${String(ran.signal)}`;
  return `exit ${String(ran.status)}`;
}

/** @type {(ran: Ran, code: number) => boolean} */
const exited = (ran, code) => ran.error === undefined && ran.status === code;

/** @type {(gate: string, verdict: Verdict, detail: string) => Reading} */
const reading = (gate, verdict, detail) => ({ gate, verdict, detail });

/**
 * @param {readonly string[]} names
 * @returns {string} The first `ADVISORIES_NAMED` names, then how many more there are.
 */
function namedAdvisories(names) {
  const named = names.slice(0, ADVISORIES_NAMED);
  const more = names.length - named.length;
  return `${named.join(", ")}${more > 0 ? ` and ${String(more)} more` : ""}`;
}

/**
 * @param {string} name The gate's name in the table of gates.
 * @param {Limits} limits
 * @returns {Reading} The audit, read by `classifyAudit` from the report pnpm prints.
 */
function readAudit(name, limits) {
  const ran = start("pnpm", ["audit", "--audit-level", "moderate", "--json"], limits);
  const end = endOf(ran, limits);
  if (ran.error !== undefined) return reading(name, VERDICT.UNMEASURED, end);
  const verdict = classifyAudit(ran.stdout, ran.status);
  if (verdict.verdict === "FOUND") {
    const count = verdict.advisories.length;
    return reading(
      name,
      VERDICT.RED,
      `${end}: ${String(count)} ${count === 1 ? "advisory" : "advisories"}: ${namedAdvisories(verdict.advisories)}`
    );
  }
  if (verdict.verdict === "CLEAN") {
    return reading(name, VERDICT.GREEN, `${end}: no advisory at moderate or above`);
  }
  return reading(name, VERDICT.UNMEASURED, `${end}: ${verdict.reason}`);
}

/**
 * @description Runs the holds gate once and reads its document with the one strict parser of it.
 * @param {string} name The gate's name in the table of gates.
 * @param {Limits} limits
 * @returns {Measured} The reading, and the document's lags when it is complete and names every lag
 *   as an npm package.
 */
function readHolds(name, limits) {
  const measured = runHoldsGate({
    gate: HOLDS_GATE,
    root: ROOT,
    args: [],
    prefix: "red-check-holds-",
    document: "holds.json",
    limits: { timeout: limits.timeoutMs, maxBuffer: limits.maxBuffer },
  });
  const { ran } = measured;
  const end = endOf(ran, limits);
  /** @type {(detail: string) => { reading: Reading, lags: null }} */
  const unmeasured = (detail) => ({
    reading: reading(name, VERDICT.UNMEASURED, detail),
    lags: null,
  });
  if ("code" in measured) {
    return unmeasured(
      measured.code === "ENOENT"
        ? `${end}: no document`
        : `${end}: its document could not be read (${measured.code})`
    );
  }
  const read = parseMeasurement(measured.text, "its document");
  if ("unread" in read) return unmeasured(`${end}: ${read.unread.join("; ")}`);
  const { lags } = read.measurement;
  const misnamed = lags.find(
    (lag) => !PACKAGE_NAME.test(lag.name) || lag.name.length > PACKAGE_NAME_LIMIT
  );
  if (misnamed !== undefined) {
    return unmeasured(
      `${end}: its document names the lag ${misnamed.name}, which is no npm package name`
    );
  }
  if (exited(ran, 0)) {
    const held = lags.filter((lag) => lag.heldBy !== null).length;
    return {
      reading: reading(
        name,
        VERDICT.GREEN,
        `${end}: ${String(lags.length)} ${lags.length === 1 ? "lag" : "lags"}, ${String(held)} held`
      ),
      lags,
    };
  }
  if (exited(ran, 1)) {
    const undocumented = lags.filter((lag) => lag.state === "undocumented").map((lag) => lag.name);
    return {
      reading: reading(
        name,
        VERDICT.RED,
        undocumented.length > 0
          ? `${end}: undocumented past the budget: ${undocumented.join(", ")}`
          : `${end}: no undocumented lag in its document; its own lines name the verdict`
      ),
      lags,
    };
  }
  return { reading: reading(name, VERDICT.UNMEASURED, end), lags };
}

/**
 * @description Reads a gate by its exit code and its pass line. GREEN needs exit 0 and the pass
 *   line, whole, on stdout; exit 1 is RED; anything else is UNMEASURED. A red or an unmeasured
 *   gate's detail carries the first line it printed on stderr.
 * @param {ExitCodeGate} gate
 * @param {Limits} [limits] `GATE_LIMITS` unless the suite hands it others; the command line never
 *   sets it.
 * @returns {Reading}
 */
export function readExitCodeGate(gate, limits = GATE_LIMITS) {
  const ran = start(gate.file, gate.args, limits);
  const end = endOf(ran, limits);
  if (ran.error !== undefined || ran.status === null) {
    return reading(gate.name, VERDICT.UNMEASURED, end);
  }
  if (ran.status === 0) {
    const pass = ran.stdout.split("\n").find((line) => gate.pass.test(line));
    return pass === undefined
      ? reading(gate.name, VERDICT.UNMEASURED, `${end}: no pass line on stdout`)
      : reading(gate.name, VERDICT.GREEN, `${end}: ${pass}`);
  }
  const said = firstLine(ran.stderr);
  return reading(
    gate.name,
    ran.status === 1 ? VERDICT.RED : VERDICT.UNMEASURED,
    said === "" ? end : `${end}: ${said}`
  );
}

/**
 * @param {string} directory
 * @returns {boolean} Whether it is still a directory and holds an entry: one that is gone, or that
 *   a link or a file replaced, holds none.
 */
function holdsAnEntry(directory) {
  try {
    return lstatSync(directory).isDirectory() && readdirSync(directory).length > 0;
  } catch {
    return false;
  }
}

/**
 * @param {string} name The gate's name in the table of gates.
 * @param {Limits} limits
 * @returns {Reading} `pnpm dedupe --check` on a cache directory made for this run and removed
 *   after it, whatever the run left there: red only when it fails with its own check error, and
 *   neither red nor green when the run left nothing in that directory.
 */
function readDedupe(name, limits) {
  const cache = mkdtempSync(path.join(tmpdir(), DEDUPE_CACHE_PREFIX));
  try {
    const ran = start("pnpm", ["dedupe", "--check", "--loglevel=error"], limits, {
      XDG_CACHE_HOME: cache,
      pnpm_config_cache_dir: cache,
      PNPM_CONFIG_CACHE_DIR: cache,
    });
    const end = endOf(ran, limits);
    if (ran.error !== undefined || ran.status === null) {
      return reading(name, VERDICT.UNMEASURED, end);
    }
    const red = ran.status !== 0 && `${ran.stdout}\n${ran.stderr}`.includes(DEDUPE_ISSUES);
    if (ran.status !== 0 && !red) {
      return reading(name, VERDICT.UNMEASURED, `${end}: no ${DEDUPE_ISSUES} in its output`);
    }
    if (!holdsAnEntry(cache)) {
      return reading(
        name,
        VERDICT.UNMEASURED,
        `${end}: pnpm left nothing in the cache directory it was handed, so it read another cache`
      );
    }
    return red
      ? reading(name, VERDICT.RED, `${end}: ${DEDUPE_ISSUES}`)
      : reading(name, VERDICT.GREEN, end);
  } finally {
    rmSync(cache, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}

/**
 * @param {readonly string[]} args
 * @returns {string | null} What git printed, trimmed, or `null` when the call failed.
 */
function gitLine(args) {
  const ran = spawnSync("git", [...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: gitEnvironment(process.env),
  });
  if (ran.error !== undefined || ran.status !== 0) return null;
  return ran.stdout.trim();
}

/** @type {(value: string | null) => string | null} */
const commitOf = (value) =>
  value !== null && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(value) ? value : null;

/**
 * @param {string} file
 * @returns {string | null} The file's path with its links resolved, or `null` when it does not
 *   resolve.
 */
function resolved(file) {
  try {
    return realpathSync(file);
  } catch {
    return null;
  }
}

/**
 * @description The state file's default place, under the main checkout's root as the repository's
 *   hooks find it: the parent of git's common directory when that directory, its links resolved,
 *   is named `.git`, which every linked worktree shares; else, or when git cannot name it, the root
 *   of this checkout.
 * @returns {string}
 */
function defaultStatePath() {
  const common = gitLine(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const directory = common === null || common === "" ? null : resolved(common);
  const root =
    directory !== null && path.basename(directory) === ".git" ? path.dirname(directory) : ROOT;
  return path.join(root, STATE_FILE);
}

/**
 * @returns {{ day: string | null, problem: string | null }} The UTC day of the window gate's latest
 *   row, read from the names of its history's files, or `null` when it holds none; and why the
 *   history could not be read, when it exists and could not.
 */
function lastWindow() {
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(path.join(ROOT, HISTORY));
  } catch (error) {
    const code = codeOf(error);
    return {
      day: null,
      problem:
        code === "ENOENT"
          ? null
          : `${HISTORY} could not be read as a directory (${code}): the state file reads lastWindow null`,
    };
  }
  const days = names
    .map((name) => rowDay(name) ?? "")
    .filter((day) => {
      const instant = Date.parse(`${day}T00:00:00.000Z`);
      return !Number.isNaN(instant) && utcDay(instant) === day;
    })
    .sort();
  return { day: days.at(-1) ?? null, problem: null };
}

/**
 * @description Dependabot's open pull requests, from one listing of every open pull request.
 * @returns {Dependabot} Their numbers, ascending, or why the listing was not read: a fixed word
 *   for the state file, and the end of a line for the person who runs the command.
 */
function listDependabot() {
  /** @type {string} */
  let text;
  try {
    text = createGh(ROOT)(OPEN_PULLS_CALL);
  } catch (error) {
    return { unread: "gh-failed", why: `could not be listed (${ghFailure(error)})` };
  }
  const read = readOpenPulls(text);
  if ("refusal" in read) return { unread: read.refusal, why: read.why };
  /** @type {number[]} */
  const open = [];
  for (const { number, fields } of read.pulls) {
    const { author } = fields;
    if (author !== null && typeof author !== "string") {
      return { unread: "no-author", why: "hold an entry whose author is no login" };
    }
    if (author === DEPENDABOT) open.push(number);
  }
  return { open: open.sort((left, right) => left - right) };
}

/**
 * @description Writes the state file whole or not at all: the text goes to a sibling file opened
 *   with `wx` under a name no other run can predict, and the sibling is renamed onto the target,
 *   which replaces a file or a symbolic link there without writing through it.
 * @param {string} target
 * @param {string} text
 * @returns {string | null} Why it could not be written, or `null` once it is.
 */
function writeWhole(target, text) {
  const staging = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${String(process.pid)}.${randomBytes(6).toString("hex")}.partial`
  );
  let created = false;
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    const descriptor = openSync(staging, "wx");
    created = true;
    try {
      writeFileSync(descriptor, text);
    } finally {
      closeSync(descriptor);
    }
    renameSync(staging, target);
    return null;
  } catch (error) {
    if (!created) return codeOf(error);
    try {
      rmSync(staging, { force: true });
      return codeOf(error);
    } catch (cleanup) {
      return `${codeOf(error)}, and ${staging} is left behind (${codeOf(cleanup)})`;
    }
  }
}

/**
 * @description The state a local run leaves. Every field is typed: numbers, ISO instants, gate
 *   names and package names of a fixed form, and fixed words.
 * @param {object} input
 * @param {number} input.now
 * @param {string} input.head
 * @param {boolean} input.onMain
 * @param {readonly Reading[]} input.readings
 * @param {Lag[] | null} input.lags The holds gate's lags, `null` when it gave no complete document.
 * @param {string | null} input.window The day of the history's latest row.
 * @param {Dependabot} input.dependabot
 * @returns {string} The file's text.
 */
function stateText({ now, head, onMain, readings, lags, window, dependabot }) {
  const named = (/** @type {Verdict} */ verdict) =>
    readings.filter((entry) => entry.verdict === verdict).map((entry) => entry.gate);
  const oldest =
    lags === null
      ? undefined
      : lags
          .filter((lag) => lag.heldBy === null)
          .sort((left, right) => left.matured - right.matured || (left.name < right.name ? -1 : 1))
          .at(0);
  const state = {
    version: 1,
    measuredAt: iso(now),
    head,
    onMain,
    red: named(VERDICT.RED),
    unmeasured: named(VERDICT.UNMEASURED),
    lastWindow: window,
    held: lags === null ? null : lags.filter((lag) => lag.heldBy !== null).length,
    oldestLag: oldest === undefined ? null : { name: oldest.name, maturedAt: oldest.maturedAt },
    dependabot: "open" in dependabot ? { open: dependabot.open } : { unread: dependabot.unread },
  };
  return `${JSON.stringify(state, null, 2)}\n`;
}

/**
 * @description What a local run leaves: Dependabot's open pull requests listed once, and the state
 *   file written to `--state`, else under the main checkout's root. None of it changes the exit
 *   code.
 * @param {object} input
 * @param {number} input.now
 * @param {string | null} input.head
 * @param {boolean} input.onMain
 * @param {readonly Reading[]} input.readings
 * @param {Lag[] | null} input.lags
 * @param {string | undefined} input.target The path `--state` names.
 * @returns {string[]} The lines for stderr: what the listing or the history could not give, and
 *   where the state file went or why it did not.
 */
function leaveState({ now, head, onMain, readings, lags, target }) {
  /** @type {string[]} */
  const lines = [];
  const dependabot = listDependabot();
  if ("unread" in dependabot) {
    lines.push(
      `${PREFIX}the open pull requests ${dependabot.why}: the state file reads dependabot unread`
    );
  }
  const window = lastWindow();
  if (window.problem !== null) lines.push(`${PREFIX}${window.problem}`);
  const file = target ?? defaultStatePath();
  if (head === null) {
    lines.push(`${PREFIX}HEAD could not be read as a commit, so no state file is written`);
  } else {
    const failure = writeWhole(
      file,
      stateText({ now, head, onMain, readings, lags, window: window.day, dependabot })
    );
    lines.push(
      failure === null
        ? `${PREFIX}wrote the state file ${file}`
        : `${PREFIX}the state file ${file} could not be written (${failure})`
    );
  }
  return lines.map((line) => escapeControls(line));
}

/** @type {(gate: string) => string} */
const titleOf = (gate) => `Clock-driven gate red: ${gate}`;

/** Each gate's issue, by its fixed title: the only issues `--remind` closes. */
const GATE_OF_TITLE = new Map(GATES.map((gate) => [titleOf(gate.name), gate.name]));

/**
 * @description One line of text as a Markdown code span. Inside one, GitHub mentions no person or
 *   team and links nothing, and the fence is one backtick longer than the longest run of backticks
 *   the text holds, so the text cannot close it; the caller escapes line breaks first, so it cannot
 *   leave its line either.
 * @param {string} text Text with its control characters escaped.
 * @returns {string}
 */
function codeSpan(text) {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = "`".repeat(longest + 1);
  return `${fence} ${text} ${fence}`;
}

/**
 * @param {Gh} gh
 * @returns {{ issues: { number: number, title: string }[] } | { problem: string }} The open issues
 *   of the label, or why they were not read.
 */
function listOpenIssues(gh) {
  const where = `the open ${LABEL.name} issues`;
  /** @type {string} */
  let text;
  try {
    text = gh(OPEN_ISSUES_CALL);
  } catch (error) {
    return { problem: `${where} could not be listed (${ghFailure(error)}), so none is closed` };
  }
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: `${where} are not JSON, so none is closed` };
  }
  if (!Array.isArray(data)) return { problem: `${where} are no list, so none is closed` };
  if (data.length >= ISSUE_PAGE) {
    return {
      problem: `${where} fill the page of ${String(ISSUE_PAGE)}, so none is closed: an issue past it could be one whose gate is green`,
    };
  }
  /** @type {{ number: number, title: string }[]} */
  const issues = [];
  for (const value of data) {
    const { number, title } = fieldsOf(value);
    if (!isPositiveInteger(number) || typeof title !== "string") {
      return { problem: `${where} hold an entry without a number or a title, so none is closed` };
    }
    issues.push({ number, title });
  }
  return { issues };
}

/**
 * @description `--remind`: one issue per RED gate through the reminder, which opens it, comments
 *   on it once a day and reopens it; then every open issue of the label whose title is a gate's
 *   and whose gate is GREEN is closed with a comment. An UNMEASURED gate's issue is left as it is.
 *   Every call runs `gh` with the checkout's root as its working directory.
 * @param {object} input
 * @param {readonly Reading[]} input.readings
 * @param {string} input.today `YYYY-MM-DD`, the UTC day of the run.
 * @param {string} input.commit The commit the run measured, as seven digits.
 * @returns {{ log: string[], problems: string[] }} One line per action, and what failed.
 */
function keepIssues({ readings, today, commit }) {
  const gh = createGh(ROOT);
  /** @type {string[]} */
  const log = [];
  /** @type {string[]} */
  const problems = [];
  const reminders = readings
    .filter((entry) => entry.verdict === VERDICT.RED)
    .map((entry) => {
      const detail = codeSpan(escapeControls(`${entry.gate}: ${entry.detail}`));
      return {
        title: titleOf(entry.gate),
        body: [
          `The clock-driven gate \`${entry.gate}\` is red on ${today} at ${commit}: ${detail}`,
          "",
          `Reproduce it on a checkout of \`main\` with \`${GATES.find((gate) => gate.name === entry.gate)?.reproduce ?? "pnpm check:red"}\`; \`pnpm check:red\` runs the five clock-driven gates.`,
          "",
          "Opened by `node scripts/testing/red-check.mjs --remind`. A run of it that finds the gate still red comments here, once a day at most, and the first run that finds the gate green closes this issue.",
        ].join("\n"),
        comment: `Still red on ${today}: ${detail}`,
      };
    });
  if (reminders.length > 0) {
    try {
      remindIssues({ gh, label: LABEL, reminders, today, log });
    } catch (error) {
      problems.push(`the issues of the red gates could not be kept: ${ghFailure(error)}`);
    }
  }
  const listed = listOpenIssues(gh);
  if ("problem" in listed) return { log, problems: [...problems, listed.problem] };
  const verdicts = new Map(readings.map((entry) => [entry.gate, entry.verdict]));
  for (const { number, title } of listed.issues) {
    const gate = GATE_OF_TITLE.get(title);
    const verdict = gate === undefined ? undefined : verdicts.get(gate);
    if (verdict === VERDICT.UNMEASURED) log.push(`leave #${String(number)}: ${title} (UNMEASURED)`);
    if (verdict !== VERDICT.GREEN) continue;
    try {
      gh(["issue", "close", String(number), "--comment", `Green on ${today} at ${commit}`]);
      log.push(`close #${String(number)}: ${title}`);
    } catch (error) {
      problems.push(`#${String(number)} could not be closed: ${ghFailure(error)}`);
    }
  }
  return { log, problems };
}

/**
 * @param {readonly string[]} argv
 * @returns {Outcome}
 */
function main(argv) {
  const parsed = parseArguments(argv);
  if ("problem" in parsed) {
    return {
      exitCode: EXIT.USAGE,
      stdout: [],
      stderr: [`${PREFIX}${escapeControls(parsed.problem)}`, ...USAGE],
    };
  }
  const { now, gate: alone } = parsed.options;
  const measured = GATES.filter((gate) => alone === undefined || gate.name === alone).map((gate) =>
    gate.read(gate.name, GATE_LIMITS)
  );
  const readings = measured.map((entry) => entry.reading);
  const lags = measured.find((entry) => entry.reading.gate === LAGS_GATE)?.lags ?? null;
  const red = readings.filter((entry) => entry.verdict === VERDICT.RED).map((entry) => entry.gate);
  const unmeasured = readings
    .filter((entry) => entry.verdict === VERDICT.UNMEASURED)
    .map((entry) => entry.gate);
  const head = commitOf(gitLine(["rev-parse", "--verify", "HEAD"]));
  const originMain = commitOf(
    gitLine(["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"])
  );
  const onMain = head !== null && head === originMain;
  /** @type {string[]} */
  const reminded = [];
  /** @type {string[]} */
  const stderr = [];
  let githubFailed = false;
  if (parsed.options.remind) {
    const kept = keepIssues({
      readings,
      today: utcDay(now),
      commit: head === null ? "an unreadable commit" : head.slice(0, 7),
    });
    reminded.push(...kept.log.map((entry) => escapeControls(`remind: ${entry}`)));
    stderr.push(...kept.problems.map((problem) => escapeControls(`${PREFIX}${problem}`)));
    githubFailed = kept.problems.length > 0;
  } else if (alone === undefined) {
    stderr.push(...leaveState({ now, head, onMain, readings, lags, target: parsed.options.state }));
  }
  const stdout = [
    ...readings.map((entry) => `${entry.gate}\t${entry.verdict}\t${escapeControls(entry.detail)}`),
    ...reminded,
    `${PREFIX}red: ${red.join(", ") || "none"}; unmeasured: ${unmeasured.join(", ") || "none"}; measured ${iso(now)} on ${head ?? "an unreadable HEAD"}${onMain ? "" : " (not origin/main)"}`,
  ];
  const unfinished = unmeasured.length > 0 || githubFailed;
  const exitCode = red.length > 0 ? EXIT.RED : unfinished ? EXIT.UNMEASURED : EXIT.GREEN;
  return { exitCode, stdout, stderr };
}

if (isEntryPoint(import.meta.url)) {
  /** @type {Outcome} */
  let outcome;
  try {
    outcome = main(process.argv.slice(2));
  } catch (error) {
    // A run that fails on its own exits 3, never 1: its caller reads 1 as a red gate.
    outcome = {
      exitCode: EXIT.UNMEASURED,
      stdout: [],
      stderr: [
        escapeControls(
          `${PREFIX}the run failed, so no gate is judged: ${error instanceof Error ? error.message : String(error)}`
        ),
      ],
    };
  }
  process.stdout.write(outcome.stdout.map((line) => `${line}\n`).join(""));
  process.stderr.write(outcome.stderr.map((line) => `${line}\n`).join(""));
  process.exitCode = outcome.exitCode;
}
