// @ts-check
/**
 * @file red-check.mjs
 * @description The clock-driven gates in one command (`pnpm check:red`): the five gates that a tree
 *   nobody changes can still turn red, because an advisory, a release or the calendar moves. It is
 *   run before a pending pull request is started or resumed, and on a schedule with `--remind`. It
 *   runs each gate as a process, in this order, from the root of the checkout it lives in, and
 *   prints one line each, `<gate><TAB><GREEN|RED|UNMEASURED><TAB><detail>`, the detail opening with
 *   how the gate ended; then one summary line that names the red and the unmeasured gates, the
 *   instant and the commit, with `(not origin/main)` when `HEAD` is not the local `origin/main`.
 *   - `audit`: `pnpm audit --audit-level moderate --json`, read by `classifyAudit`
 *     (`lib/audit-report.mjs`): GREEN when the report's `advisories` map is empty and pnpm exited
 *     0, RED naming each advisory when the map holds one, UNMEASURED for anything else.
 *   - `holds`: `node scripts/testing/holds-gate.mjs --json <path>`, the path inside a directory made
 *     for the run and removed after it, since a run of that gate that measures nothing leaves the
 *     path as it was. GREEN on exit 0 and RED on exit 1, each with a complete document (version 1,
 *     `complete: true`, every lag named as an npm package and dated); no document,
 *     `complete: false`, a document of another shape or another exit is UNMEASURED.
 *   - `watchlist`: `node scripts/testing/maturity-watchlist.mjs --check`: exit 0 GREEN, 1 RED, any
 *     other UNMEASURED.
 *   - `dedupe`: `pnpm dedupe --check --loglevel=error`: exit 0 GREEN; a non-zero exit whose output
 *     holds `ERR_PNPM_DEDUPE_CHECK_ISSUES` RED; any other failure UNMEASURED.
 *   - `window`: `node scripts/testing/dependency-window-gate.mjs`: exit 0 GREEN, 1 RED (that gate
 *     exits 1 whenever a rule is red, even beside an input it could not read), 3 or any other
 *     UNMEASURED.
 *   A gate that cannot be started, is killed or runs past `GATE_TIMEOUT_MS` is UNMEASURED. Each gate
 *   is the file beside this one, or `pnpm` from `PATH`, started from an argument array with no
 *   shell, in the root, without the variables that point git at another repository. No flag or
 *   variable of this command names, skips or replaces a gate, and none reaches one: `--instant`
 *   dates the report alone, and every gate reads its own clock.
 *
 *   EXIT CODES. 0 every gate GREEN; 1 at least one RED; 3 no RED and at least one UNMEASURED, or,
 *   under `--remind`, a GitHub call that failed or a listing it refused; 2 a usage error, which runs
 *   no gate. A gate that could not be measured is never counted GREEN and never opens an issue.
 *
 *   A LOCAL RUN (no `--remind`) also lists the open pull requests in one call, asked as the window
 *   gate asks them, through the issue reminder's `createGh`, and keeps Dependabot's. Then it writes
 *   the STATE FILE the turn-start hook reads: `<main checkout>/.claude/state/dependency-window.json`,
 *   the main checkout being the parent of `git rev-parse --git-common-dir`, so every linked
 *   worktree writes the same file, or the path `--state` names. It holds `{ version: 1, measuredAt,
 *   head, onMain, red, unmeasured, lastWindow, held, oldestLag, dependabot }`: `lastWindow` is the
 *   UTC day the latest row of the window gate's history is named for, or `null`; `held` counts the
 *   lags a hold row names, and `oldestLag`, `{ name, maturedAt }`, is the earliest-matured lag no
 *   hold row names, both `null` when the holds gate gave no complete document; `dependabot` is
 *   `{ open: [<number>...] }` or `{ unread: <word> }`, the word one of `gh-failed`, `not-json`,
 *   `not-a-list`, `full-page` and `malformed-entry`. Every field is typed (numbers, ISO instants,
 *   gate names, npm package names, fixed words), so no text of GitHub's reaches it. It is written
 *   whole: to a sibling file created with `wx` under a name no other run can predict, renamed onto
 *   the target, which replaces a file or a symbolic link there instead of writing through it. A
 *   listing that fails and a state file that cannot be written are named on stderr and change no
 *   exit code: they are information.
 *
 *   `--remind` writes no state file and lists no pull request. It keeps one issue per RED gate
 *   through `remindIssues` (`lib/issue-reminder.mjs`): the label `clock-gate-red`, the fixed title
 *   `Clock-driven gate red: <gate>`, a body with the gate's detail and the command that reproduces
 *   it, and `Still red on <date>: <detail>` as the day's comment. After it, the label's open issues
 *   are listed once (`gh issue list --label clock-gate-red --state open --json number,title --limit
 *   100`, a full page refused), and each whose title is one of the five fixed titles and whose gate
 *   is GREEN is closed with the comment `Green on <date> at <sha7>`; the issue of an UNMEASURED gate
 *   is left open and uncommented, and no other issue is touched. A detail reaches an issue inside a
 *   Markdown code span whose fence it cannot close, so a name in it mentions no person or team.
 *
 *   OUTPUT. Every line has the control characters of what a report, a document or GitHub carried
 *   escaped, and of what `gh` prints on stderr it passes the first line, cut at 200 characters. The
 *   command reads no token and passes none in an argument: `gh` reads its own from its environment.
 *
 *   RESIDUAL LIMITS: (1) a node gate that fails before its own error handling (its file missing, a
 *   syntax error, a module it imports missing) exits 1, which `watchlist` and `window` read as RED:
 *   never GREEN, but a red that is no verdict, which the gate's own lines show; (2) it measures the
 *   checkout it runs in, `main` or not, and says which in the summary; (3) `--instant` dates the
 *   report, the state file and the reminder's day, never the gates' clocks, so a run given one
 *   states an instant its gates did not read; (4) `lastWindow` reads the names of the history's
 *   files, not their contents, which the window gate judges; (5) an issue of the label whose title
 *   was changed by hand is never closed by the command.
 *
 *   Usage: `node scripts/testing/red-check.mjs [--state <path>] [--instant <iso>]` and `node
 *   scripts/testing/red-check.mjs --remind [--instant <iso>]`. `--instant` is an instant in UTC,
 *   `<YYYY-MM-DD>T<hh:mm:ss>[.<ms>]Z`. Exit 0 every gate green, 1 a red gate, 2 a usage error, 3 no
 *   red gate and one unmeasured.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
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
import { createGh, fieldsOf, remindIssues } from "./lib/issue-reminder.mjs";

const PREFIX = "red-check: ";
const USAGE = Object.freeze([
  "usage: node scripts/testing/red-check.mjs [--state <path>] [--instant <iso>]",
  "       node scripts/testing/red-check.mjs --remind [--instant <iso>]",
]);
/** The exit codes: a red gate wins over one that could not be measured. */
const EXIT = Object.freeze({ GREEN: 0, RED: 1, USAGE: 2, UNMEASURED: 3 });
const VERDICT = Object.freeze({ GREEN: "GREEN", RED: "RED", UNMEASURED: "UNMEASURED" });
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HOLDS_GATE = fileURLToPath(new URL("./holds-gate.mjs", import.meta.url));
const WATCHLIST = fileURLToPath(new URL("./maturity-watchlist.mjs", import.meta.url));
const WINDOW_GATE = fileURLToPath(new URL("./dependency-window-gate.mjs", import.meta.url));
/**
 * How long one gate may run before it is stopped and read UNMEASURED: well above the slowest gate's
 * run against a slow registry, so a hung network call ends the run instead of holding it.
 */
const GATE_TIMEOUT_MS = 5 * 60 * 1000;
/** How much of a line another program printed is passed on, so one line never floods the log. */
const LINE_LIMIT = 200;
/** The instant `--instant` accepts: UTC always, so no time zone of the machine reads into it. */
const FLAG_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
/** The instant as `Date.prototype.toISOString` writes it, which the holds gate's document holds. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** An npm package name, the form a name must have to reach the state file. */
const PACKAGE_NAME = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/;
/** npm's longest package name. */
const PACKAGE_NAME_LIMIT = 214;
const LAG_STATES = new Set(["within-budget", "held", "undocumented"]);
const DEDUPE_ISSUES = "ERR_PNPM_DEDUPE_CHECK_ISSUES";
/**
 * The window gate's history, read for the day of its latest row. The gates are run as processes
 * and never imported, so the directory and the form of a row's name are named here as that gate
 * names them.
 */
const HISTORY = "scripts/testing/dependency-window-history";
const ROW_NAME = /^(\d{4}-\d{2}-\d{2})-window(?:-[2-9]|-[1-9]\d+)?\.json$/;
/** The state file's place under the main checkout's root. */
const STATE_FILE = path.join(".claude", "state", "dependency-window.json");
/** GitHub's largest page: a listing that fills it may leave an entry past it. */
const PAGE = 100;
/**
 * The open pull requests, asked as the window gate asks them: one call, an argument array, and
 * `--jq` keeping what is needed of each, its number and its author, since a page of whole pull
 * request objects would overflow the output `createGh` reads.
 */
const OPEN_PULLS_CALL = Object.freeze([
  "api",
  `repos/{owner}/{repo}/pulls?state=open&per_page=${String(PAGE)}`,
  "--jq",
  "map({number, author: .user.login})",
]);
/** The author GitHub gives every pull request Dependabot opens. */
const DEPENDABOT = "dependabot[bot]";
/** Each gate, in the order it runs, with the command that reproduces it on a checkout of `main`. */
const REPRODUCE = new Map([
  ["audit", "pnpm audit --audit-level moderate --json"],
  ["holds", "node scripts/testing/holds-gate.mjs"],
  ["watchlist", "node scripts/testing/maturity-watchlist.mjs --check"],
  ["dedupe", "pnpm dedupe --check"],
  ["window", "node scripts/testing/dependency-window-gate.mjs"],
]);
const GATES = Object.freeze([...REPRODUCE.keys()]);
/** The label of the issues `--remind` keeps, one per red gate. */
const LABEL = Object.freeze({
  name: "clock-gate-red",
  color: "b60205",
  description: "A clock-driven gate that a scheduled run of red-check.mjs found red",
});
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
  String(PAGE),
]);

/** @typedef {"GREEN" | "RED" | "UNMEASURED"} Verdict */
/** @typedef {{ gate: string, verdict: Verdict, detail: string }} Reading */
/**
 * @typedef {object} Lag A lag of the holds gate's document.
 * @property {string} name
 * @property {string} state
 * @property {string} maturedAt
 * @property {number} matured The same instant, in epoch milliseconds.
 * @property {string | null} heldBy
 */
/** @typedef {import("node:child_process").SpawnSyncReturns<string>} Ran */
/** @typedef {import("./lib/issue-reminder.mjs").Gh} Gh */
/**
 * @typedef {object} Options
 * @property {number} now The instant the run is dated with, in epoch milliseconds.
 * @property {boolean} remind Whether the run keeps the issues of the red gates.
 * @property {string | undefined} state The state file `--state` names.
 */
/** @typedef {{ open: number[] } | { unread: string, why: string }} Dependabot */
/** @typedef {{ exitCode: number, stdout: string[], stderr: string[] }} Outcome */

/** @type {(error: unknown) => string} */
const codeOf = (error) =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : String(error);

/** @type {(instant: number) => string} */
const iso = (instant) => new Date(instant).toISOString();

/** @type {(value: unknown) => value is number} */
const isPositiveInteger = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/**
 * @description Writes every control character (C0, DEL and C1) as `\u` and four hexadecimal
 *   digits, so text a report, a document or GitHub carries can reach a line of output and never act
 *   on the terminal that shows it or start a line of its own. The window gate's lines are escaped
 *   the same way.
 * @param {string} text
 * @returns {string} The text with its control characters escaped.
 */
function escapeControls(text) {
  return [...text]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      const control = code < 0x20 || (code >= 0x7f && code <= 0x9f);
      return control ? `\\u${code.toString(16).padStart(4, "0")}` : character;
    })
    .join("");
}

/**
 * @param {string} text What another program printed.
 * @returns {string} Its first line that holds text, cut at `LINE_LIMIT` characters.
 */
function firstLine(text) {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT)}…` : line;
}

/**
 * @param {unknown} error What `createGh`'s runner threw.
 * @returns {string} Why the call failed, in one line: the first line `gh` printed on stderr, else
 *   its exit status, else the error's own first line.
 */
function ghFailure(error) {
  const { stderr, status } = fieldsOf(error);
  const said = typeof stderr === "string" ? firstLine(stderr) : "";
  if (said !== "") return said;
  if (typeof status === "number") return `gh exited ${String(status)}`;
  return firstLine(error instanceof Error ? error.message : String(error));
}

/**
 * @param {string} text The value of `--instant`.
 * @returns {number | null} The instant in epoch milliseconds, or `null` when it is no calendar
 *   instant in UTC.
 */
function flagInstant(text) {
  if (!FLAG_INSTANT.test(text)) return null;
  const instant = Date.parse(text);
  const seconds = "YYYY-MM-DDThh:mm:ss".length;
  return Number.isNaN(instant) || iso(instant).slice(0, seconds) !== text.slice(0, seconds)
    ? null
    : instant;
}

/**
 * @param {unknown} value
 * @returns {number | null} The instant in epoch milliseconds when it is written exactly as
 *   `toISOString` writes it; `null` otherwise.
 */
function instantOf(value) {
  if (typeof value !== "string" || !ISO_INSTANT.test(value)) return null;
  const instant = Date.parse(value);
  return Number.isNaN(instant) || iso(instant) !== value ? null : instant;
}

/**
 * @description Reads the command line: `--remind` takes no value, `--state` and `--instant` take
 *   one each, each flag is given at most once, `--state` never beside `--remind`, and every other
 *   argument is refused, so no argument can name, skip or replace a gate.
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
    if (flag !== "--state" && flag !== "--instant") {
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
  if (remind && state !== undefined) {
    return { problem: "--state belongs to a local run: --remind writes no state file" };
  }
  return {
    options: { now, remind, state: state === undefined ? undefined : path.resolve(state) },
  };
}

/**
 * @description Starts one program in the root, from an argument array and with no shell, without
 *   the variables that would point git at another repository, and stops it after
 *   `GATE_TIMEOUT_MS`.
 * @param {string} file
 * @param {readonly string[]} args
 * @returns {Ran}
 */
function start(file, args) {
  return spawnSync(file, [...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: gitEnvironment(process.env),
    maxBuffer: 64 * 1024 * 1024,
    timeout: GATE_TIMEOUT_MS,
  });
}

/**
 * @param {Ran} ran
 * @returns {string} How the program ended: its exit code, the signal that killed it, or why it
 *   could not start or was stopped.
 */
function endOf(ran) {
  if (ran.error !== undefined) {
    const code = codeOf(ran.error);
    return code === "ETIMEDOUT"
      ? `stopped after ${String(GATE_TIMEOUT_MS / 1000)} s`
      : `could not be started (${code})`;
  }
  if (ran.status === null) return `killed by ${String(ran.signal)}`;
  return `exit ${String(ran.status)}`;
}

/** @type {(ran: Ran, code: number) => boolean} */
const exited = (ran, code) => ran.error === undefined && ran.status === code;

/** @type {(gate: string, verdict: Verdict, detail: string) => Reading} */
const reading = (gate, verdict, detail) => ({ gate, verdict, detail });

/** @returns {Reading} The audit, read by `classifyAudit` from the report pnpm prints. */
function readAudit() {
  const ran = start("pnpm", ["audit", "--audit-level", "moderate", "--json"]);
  const end = endOf(ran);
  if (ran.error !== undefined) return reading("audit", VERDICT.UNMEASURED, end);
  const verdict = classifyAudit(ran.stdout, ran.status);
  if (verdict.verdict === "FOUND") {
    const count = verdict.advisories.length;
    return reading(
      "audit",
      VERDICT.RED,
      `${end}: ${String(count)} ${count === 1 ? "advisory" : "advisories"}: ${verdict.advisories.join(", ")}`
    );
  }
  if (verdict.verdict === "CLEAN") {
    return reading("audit", VERDICT.GREEN, `${end}: no advisory at moderate or above`);
  }
  return reading("audit", VERDICT.UNMEASURED, `${end}: ${verdict.reason}`);
}

/**
 * @description Reads the holds gate's `--json` document: version 1, `complete: true`, a list of
 *   packages, and every lag named as an npm package, dated as `toISOString` writes, and held by a
 *   hold row's cell or by none.
 * @param {string} text
 * @returns {{ lags: Lag[] } | { problem: string }}
 */
function holdsDocument(text) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: "its document is not JSON" };
  }
  const document = fieldsOf(data);
  if (document.complete === false) return { problem: "its document says complete: false" };
  if (document.version !== 1 || document.complete !== true || !Array.isArray(document.packages)) {
    return { problem: "its document is not the holds gate's complete version 1" };
  }
  /** @type {Lag[]} */
  const lags = [];
  for (const value of document.packages) {
    const { name, state, maturedAt, heldBy } = fieldsOf(value);
    if (typeof state !== "string" || !LAG_STATES.has(state)) continue;
    const matured = instantOf(maturedAt);
    if (
      typeof name !== "string" ||
      !PACKAGE_NAME.test(name) ||
      name.length > PACKAGE_NAME_LIMIT ||
      matured === null ||
      (heldBy !== null && (typeof heldBy !== "string" || heldBy === ""))
    ) {
      return {
        problem:
          "a lag of its document lacks a package name, a maturity instant or a hold row of the form the holds gate writes",
      };
    }
    lags.push({ name, state, maturedAt: iso(matured), matured, heldBy });
  }
  return { lags };
}

/**
 * @description Runs the holds gate with `--json` on a path inside a directory made for this run,
 *   reads the document once, and removes the directory: a run of that gate that measures nothing
 *   leaves the path as it was, so a path is never used twice.
 * @returns {{ reading: Reading, lags: Lag[] | null }} The reading, and the document's lags when it
 *   is complete.
 */
function readHolds() {
  const directory = mkdtempSync(path.join(tmpdir(), "red-check-holds-"));
  try {
    const document = path.join(directory, "holds.json");
    const ran = start(process.execPath, [HOLDS_GATE, "--json", document]);
    const end = endOf(ran);
    /** @type {string} */
    let text;
    try {
      text = readFileSync(document, "utf8");
    } catch {
      return { reading: reading("holds", VERDICT.UNMEASURED, `${end}: no document`), lags: null };
    }
    const read = holdsDocument(text);
    if ("problem" in read) {
      return {
        reading: reading("holds", VERDICT.UNMEASURED, `${end}: ${read.problem}`),
        lags: null,
      };
    }
    const { lags } = read;
    if (exited(ran, 0)) {
      const held = lags.filter((lag) => lag.heldBy !== null).length;
      return {
        reading: reading(
          "holds",
          VERDICT.GREEN,
          `${end}: ${String(lags.length)} ${lags.length === 1 ? "lag" : "lags"}, ${String(held)} held`
        ),
        lags,
      };
    }
    if (exited(ran, 1)) {
      const undocumented = lags
        .filter((lag) => lag.state === "undocumented")
        .map((lag) => lag.name);
      return {
        reading: reading(
          "holds",
          VERDICT.RED,
          undocumented.length > 0
            ? `${end}: undocumented past the budget: ${undocumented.join(", ")}`
            : `${end}: no undocumented lag in its document; its own lines name the verdict`
        ),
        lags,
      };
    }
    return { reading: reading("holds", VERDICT.UNMEASURED, end), lags };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * @param {string} gate
 * @param {Ran} ran
 * @returns {Reading} GREEN on exit 0, RED on exit 1, UNMEASURED on anything else.
 */
function byExitCode(gate, ran) {
  const end = endOf(ran);
  if (exited(ran, 0)) return reading(gate, VERDICT.GREEN, end);
  if (exited(ran, 1)) return reading(gate, VERDICT.RED, end);
  return reading(gate, VERDICT.UNMEASURED, end);
}

/** @returns {Reading} `pnpm dedupe --check`: red only when it fails with its own check error. */
function readDedupe() {
  const ran = start("pnpm", ["dedupe", "--check", "--loglevel=error"]);
  const end = endOf(ran);
  if (ran.error !== undefined || ran.status === null) {
    return reading("dedupe", VERDICT.UNMEASURED, end);
  }
  if (ran.status === 0) return reading("dedupe", VERDICT.GREEN, end);
  if (`${ran.stdout}\n${ran.stderr}`.includes(DEDUPE_ISSUES)) {
    return reading("dedupe", VERDICT.RED, `${end}: ${DEDUPE_ISSUES}`);
  }
  return reading("dedupe", VERDICT.UNMEASURED, `${end}: no ${DEDUPE_ISSUES} in its output`);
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
 * @description The state file's default place: under the root of the main checkout, the parent
 *   of the repository's common directory, which every linked worktree shares, as the battery's
 *   state is found.
 * @returns {string | null} Its path, or `null` when git cannot name the common directory.
 */
function defaultStatePath() {
  const common = gitLine(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common === null || common === "" ? null : path.join(path.dirname(common), STATE_FILE);
}

/**
 * @returns {string | null} The UTC day of the window gate's latest row, read from the names of its
 *   history's files, or `null` when it holds none.
 */
function lastWindow() {
  /** @type {string[]} */
  let names;
  try {
    names = readdirSync(path.join(ROOT, HISTORY));
  } catch {
    return null;
  }
  const days = names
    .map((name) => ROW_NAME.exec(name)?.[1] ?? "")
    .filter((day) => {
      const instant = Date.parse(`${day}T00:00:00.000Z`);
      return !Number.isNaN(instant) && iso(instant).slice(0, day.length) === day;
    })
    .sort();
  return days.at(-1) ?? null;
}

/**
 * @description Dependabot's open pull requests, from one listing of every open pull request.
 * @returns {Dependabot} Their numbers, ascending, or why the listing was not read: a fixed word
 *   for the state file, and a line for the person who runs the command.
 */
function listDependabot() {
  /** @type {string} */
  let text;
  try {
    text = createGh()(OPEN_PULLS_CALL);
  } catch (error) {
    return { unread: "gh-failed", why: `could not be listed (${ghFailure(error)})` };
  }
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { unread: "not-json", why: "are not JSON" };
  }
  if (!Array.isArray(data)) return { unread: "not-a-list", why: "are no list" };
  if (data.length >= PAGE) {
    return { unread: "full-page", why: `fill the page of ${String(PAGE)}` };
  }
  /** @type {number[]} */
  const open = [];
  for (const value of data) {
    const { number, author } = fieldsOf(value);
    if (!isPositiveInteger(number) || (author !== null && typeof author !== "string")) {
      return { unread: "malformed-entry", why: "hold an entry without a number or an author" };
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
 * @description The state a local run leaves for the turn-start hook. Every field is typed: numbers,
 *   ISO instants, gate names and package names of a fixed form, and fixed words.
 * @param {object} input
 * @param {number} input.now
 * @param {string} input.head
 * @param {boolean} input.onMain
 * @param {readonly Reading[]} input.readings
 * @param {Lag[] | null} input.lags The holds gate's lags, `null` when it gave no complete document.
 * @param {Dependabot} input.dependabot
 * @returns {string} The file's text.
 */
function stateText({ now, head, onMain, readings, lags, dependabot }) {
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
    lastWindow: lastWindow(),
    held: lags === null ? null : lags.filter((lag) => lag.heldBy !== null).length,
    oldestLag: oldest === undefined ? null : { name: oldest.name, maturedAt: oldest.maturedAt },
    dependabot: "open" in dependabot ? { open: dependabot.open } : { unread: dependabot.unread },
  };
  return `${JSON.stringify(state, null, 2)}\n`;
}

/**
 * @description What a local run leaves: Dependabot's open pull requests listed once, and the state
 *   file written to `--state`, else under the main checkout's root. Neither changes the exit code.
 * @param {object} input
 * @param {number} input.now
 * @param {string | null} input.head
 * @param {boolean} input.onMain
 * @param {readonly Reading[]} input.readings
 * @param {Lag[] | null} input.lags
 * @param {string | undefined} input.target The path `--state` names.
 * @returns {string[]} The lines for stderr: what the listing could not read, and where the state
 *   file went or why it did not.
 */
function leaveState({ now, head, onMain, readings, lags, target }) {
  /** @type {string[]} */
  const lines = [];
  const dependabot = listDependabot();
  if ("unread" in dependabot) {
    lines.push(
      `${PREFIX}the open pull requests ${dependabot.why}, so the state file reads dependabot unread`
    );
  }
  const file = target ?? defaultStatePath();
  if (head === null) {
    lines.push(`${PREFIX}HEAD could not be read as a commit, so no state file is written`);
  } else if (file === null) {
    lines.push(
      `${PREFIX}git could not name the repository's common directory, so no state file is written`
    );
  } else {
    const failure = writeWhole(file, stateText({ now, head, onMain, readings, lags, dependabot }));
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
const GATE_OF_TITLE = new Map(GATES.map((gate) => [titleOf(gate), gate]));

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
  if (data.length >= PAGE) {
    return {
      problem: `${where} fill the page of ${String(PAGE)}, so none is closed: an issue past it could be one whose gate is green`,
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
 * @param {object} input
 * @param {readonly Reading[]} input.readings
 * @param {string} input.today `YYYY-MM-DD`, the UTC day of the run.
 * @param {string} input.commit The commit the run measured, as seven digits.
 * @returns {{ log: string[], problems: string[] }} One line per action, and what failed.
 */
function keepIssues({ readings, today, commit }) {
  const gh = createGh();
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
          `Reproduce it on a checkout of \`main\` with \`${REPRODUCE.get(entry.gate) ?? "pnpm check:red"}\`; \`pnpm check:red\` runs the five clock-driven gates.`,
          "",
          "Opened by `node scripts/testing/red-check.mjs --remind`: it comments here once a day while the gate stays red, and closes this issue on the first run that finds the gate green.",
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
  const { now } = parsed.options;
  const audit = readAudit();
  const holds = readHolds();
  const readings = [
    audit,
    holds.reading,
    byExitCode("watchlist", start(process.execPath, [WATCHLIST, "--check"])),
    readDedupe(),
    byExitCode("window", start(process.execPath, [WINDOW_GATE])),
  ];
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
      today: iso(now).slice(0, "YYYY-MM-DD".length),
      commit: head === null ? "an unreadable commit" : head.slice(0, 7),
    });
    reminded.push(...kept.log.map((entry) => escapeControls(`remind: ${entry}`)));
    stderr.push(...kept.problems.map((problem) => escapeControls(`${PREFIX}${problem}`)));
    githubFailed = kept.problems.length > 0;
  } else {
    stderr.push(
      ...leaveState({ now, head, onMain, readings, lags: holds.lags, target: parsed.options.state })
    );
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

/** @returns {boolean} True when the process runs this file, so importing it runs nothing. */
function isEntryPoint() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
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
