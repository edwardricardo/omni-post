// @ts-check
/**
 * @file dependency-window-gate.mjs
 * @description The record of ADR-0036's weekly dependency window, and the gate that reads it
 *   (`pnpm check:dependency-window`).
 *
 *   A ROW is one file of `scripts/testing/dependency-window-history/`, named
 *   `<YYYY-MM-DD>-window.json`, or `-window-2.json`, `-window-3.json` when that day already holds
 *   one, the date being the UTC day of the row's `instant`. It holds `{ version: 1, instant,
 *   updates }`, keys in that order; a correction adds `supersedes`, the file name of the row it
 *   corrects, and `reason` after `instant`. `updates` holds one entry per package, sorted by name,
 *   each `name`, `installed`, `target`, `maturedAt` (the maturity instant of its oldest unmet stable
 *   release), `days` (`floor((instant − maturedAt) / 1 day)`, the number the holds gate prints), and
 *   exactly one decision: `taken: { pull }`, the pull request that takes it, or
 *   `left: { reason, hold? }`, `hold` being the `Package` cell of the hold row that covers the lag.
 *   A row is parsed strictly: a key it does not hold, a key it lacks or a value of another shape is
 *   refused, never ignored, and its text must be exactly the one `--record` writes for what it
 *   holds (`JSON.stringify` with two spaces and one final newline, which Prettier keeps under this
 *   repository's configuration), so a repeated key, another order, other spacing or a stray byte
 *   is refused too. A row is never rewritten: a correction is a new row of the same week,
 *   not earlier than the row it supersedes by name, and restates the whole window. A row is
 *   superseded at most once, and the EFFECTIVE row of a week is the one nothing supersedes.
 *
 *   THE MEASUREMENT is the holds gate's `--json` document (`holds-gate.mjs`), never its printed
 *   lines. With no `--lags` the command runs the holds gate itself at the instant it reads as now,
 *   in the root, with `--json` on a file inside a fresh scratch directory it removes afterwards, so
 *   no path serves two runs. A LAG is a package in state `within-budget`, `held` or `undocumented`.
 *
 *   THE WEEK, in UTC. `now` is `--instant`, else the clock, read once; nothing in the environment
 *   moves it. A week opens at `T`, the latest Tuesday 00:00:00.000Z at or before an instant, and
 *   lasts 7 days. Its deadline is `T + GRACE_DAYS` days, Thursday 00:00Z: Tuesday and Wednesday
 *   stand for ADR-0036's "every Tuesday, or the first day worked after it", which a machine cannot
 *   tell. A lag is DUE at `T` when `maturedAt ≤ T`. A lag is LAST-WINDOW at `T` when
 *   `maturedAt ≤ T − 23 d`: its 30-day budget ends before the next window opens. The GOVERNING row
 *   is the effective row of the latest week that has a row dated no later than now; `Tr` is that
 *   week's opening.
 *
 *   `--record` writes one row for the week that holds now, whole or not at all, and never over a
 *   file: the text goes to a sibling file of an unpredictable name, opened with `wx` and flushed to
 *   the disk, which is hard-linked to the row's name and then removed; a link fails when its name
 *   exists, so two runs at once never take one name. The row's name is built from the instant and
 *   the fixed slug alone. Every lag due at `T` needs a decision, `--take <name>=<pull>` or
 *   `--leave <name>=<reason>`; a lag a hold row covers is left by default, with the reason `held`
 *   and its hold. A lag not yet due enters only when a flag names it. It refuses, exit 1: R0's
 *   verdict, read first and alone, as the gate reads it; a flag that names no current lag; a due
 *   lag with no decision; a `--take` whose pull request is not open, whatever the lag's age; a
 *   `--leave` of a last-window lag no hold row covers, since the gate would be red on the row it
 *   writes; a week that already has a row, unless `--supersedes` names the row that stands for it,
 *   with `--reason`; and a history R1 or R2 refuses. It prints
 *   `recorded <path>: <n> taken, <m> left (<k> held)`. A row it cannot write, on a full disk or an
 *   I/O error, exits 3 with no row recorded and its sibling removed, or named when it cannot be; a
 *   row written whose sibling cannot be removed prints its recorded line and exits 3, naming the
 *   sibling. `createRow` takes the file-system operations it calls as a parameter that exists for
 *   the suite alone: its default is Node's own, and the command line never sets it.
 *
 *   THE GATE is red, exit 1, when:
 *   - R0: the `Superseded by` header line of ADR-0036 names an ADR, or reads neither `—` nor one.
 *     R0 is read first, and alone, by the gate and by `--record`.
 *   - R1: a history entry is no row: an entry that is no regular file named as a row, text that is
 *     not UTF-8, not JSON or not in the form `--record` writes, not `version: 1`, a file date that
 *     is not the UTC day of the instant,
 *     `days` that do not follow from `maturedAt` and the instant, a `maturedAt` after the instant,
 *     both or neither of `taken` and `left`, a `pull` that is no positive integer, an empty reason,
 *     names unsorted or repeated, a `supersedes` that names no row, a row of another week, a later
 *     row or the row itself, a row superseded twice, or a week whose rows do not leave exactly one
 *     standing. R3 to R6 are judged once R1 accepts the history.
 *   - R2: a row's instant is after now: a forged date, or a clock set back.
 *   - R3: now is at or past the deadline of the week that holds it, a lag is due at its opening, and
 *     no row has its instant inside `[T(now), now]`.
 *   - R4: a current lag due at `Tr` has no entry in the governing row.
 *   - R5: an entry of the governing row whose package still lags at the same installed version
 *     carries another `maturedAt` than the measurement's, or a `left.hold` that is not the hold row
 *     the measurement names for the lag.
 *   - R6: a current lag is last-window at `Tr`, no hold row covers it, and the governing row has no
 *     `taken` entry for it whose pull request is open.
 *   - R7, against a base (`--base`, else `FITNESS_BASE_REF`): a row of the base is absent, differs
 *     by a byte, or is replaced by a directory on the head (the root's disk), or a row the head adds
 *     has its instant outside `[T(now), now]`.
 *   R6 reads GitHub only when a last-window lag no hold row covers is taken by the governing row:
 *   one call, `gh api repos/{owner}/{repo}/pulls?state=open&per_page=100 --jq 'map({number})'`, its
 *   arguments an array, through the issue reminder's `createGh`, which asks for each open pull
 *   request's number alone; `--pulls <file>` hands such a list in as a file. A pull request that
 *   does not exist, is closed or is merged reads as not open, so no error text is parsed.
 *
 *   FAIL-CLOSED. A missing or empty history can only turn red, by R3: it never passes a week that has
 *   a due lag. Exit 3 is what lies outside the tree and a retry can change: a measurement that is
 *   absent, is not the holds gate's version 1 document, does not say `complete: true` or was taken
 *   at another instant than the one asked for; the open listing failing, unreadable, or filling its
 *   page of 100; a base that does not resolve or cannot be read; a row `--record` cannot write. A
 *   verdict wins over it: a rule that is red is certain whatever else could not be read, so the run
 *   exits 1 and names the unread input after the verdicts, and exits 3 only when no rule is red;
 *   `--record` does the same with its refusals.
 *   A malformed row is R1, exit 1, a state of the tree a retry meets unchanged. Exit 2 is a usage
 *   error, `--lags` without `--instant` or measured at another instant among them, so a stale
 *   measurement is never read in silence, and a `--take` or `--leave` whose package name holds a
 *   control character. Every line the command prints has its control characters escaped, and of
 *   what `gh` prints on stderr it passes on the first line, cut at 200 characters.
 *
 *   RESIDUAL LIMITS: (1) it measures the holds gate's population alone: a production dependency, and
 *   a Dependabot proposal outside that population, are not measured here (ADR-0036's scope); (2) R6
 *   proves the pull request is open, not that it bumps the package, and the holds gate still turns
 *   red at day 30 whatever a row says; (3) a `left.reason` is prose, which nothing reads; (4) with no
 *   base, on a push, on a schedule and by hand, R7 does not run; (5) from the deadline until the
 *   week's row merges, every push and every pull request is red, by R3 itself; (6) a week nobody
 *   works is red from its Thursday while a lag is due, and stays a visible hole in the history; (7) a
 *   clock set back by less than the distance to the newest row reads an earlier day, which R2 does
 *   not see; (8) R5 compares an entry only while its package still lags at the same installed
 *   version, so an entry recorded at another installed version is compared with nothing, and no
 *   verdict reads its `installed`, `target` or `maturedAt` (R6 reads the measurement); (9) a `left`
 *   entry without a `hold` is not refused when a hold row covers the lag, because a hold row added
 *   in mid-week would otherwise force a correction; (10) `--root` chooses the data and the tree the
 *   holds gate measures, and a history directory that is a symbolic link is read and written
 *   through; (11) a `--record` killed between creating its sibling file and removing it leaves the
 *   sibling in the history, which R1 refuses as no row until it is removed; (12) `--record` needs a
 *   file system that accepts a hard link inside the history directory; where it does not, it
 *   refuses with exit 3, names the cause and records nothing.
 *
 *   RETIRES WHEN an ADR supersedes ADR-0036's weekly window (updates merging with no window run by a
 *   person, or the holds gate's population leaving): R0 reads the `Superseded by` line of
 *   `docs/technical/ADR-0036-dependency-update-cadence.md` and fails, naming this gate's removal.
 *
 *   Usage: `node scripts/testing/dependency-window-gate.mjs [--base <ref>] [--root <dir>]
 *   [--instant <iso>] [--lags <file>] [--pulls <file>]` and `node
 *   scripts/testing/dependency-window-gate.mjs --record [--take <name>=<pull>]...
 *   [--leave <name>=<reason>]... [--supersedes <row> --reason <text>] [--root <dir>]
 *   [--instant <iso>] [--lags <file>] [--pulls <file>]`. `--instant` is an ISO instant in UTC;
 *   `--lags` is a holds gate document taken at that instant; `--pulls` is a JSON list of objects
 *   that each carry an open pull request's `number`. Exit 0 clean or recorded, 1 a verdict or a
 *   refusal, 2 a usage error, 3 an input it could not read or a row it could not write, and no
 *   verdict.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";
import { createGit } from "./error-sites-gate.mjs";
import { gitEnvironment } from "./lib/git-environment.mjs";
import { createGh, fieldsOf } from "./lib/issue-reminder.mjs";

/** The history's directory, relative to the root. */
export const HISTORY = "scripts/testing/dependency-window-history";
/** The decision record whose `Superseded by` header line is this gate's death condition. */
export const ADR = "docs/technical/ADR-0036-dependency-update-cadence.md";
/**
 * The days a week's window has before a missed one is red: Tuesday and Wednesday, so the deadline
 * is Thursday 00:00 UTC. ADR-0036's "the first day worked after it" is no day a machine can tell,
 * so the grace is a fixed span of the calendar.
 */
export const GRACE_DAYS = 2;

/**
 * The exit codes. A verdict wins over an input that could not be read: a red rule is certain
 * whatever else is unread, so 3 means that no rule is red and something could not be read, or a
 * row could not be written.
 */
const EXIT = Object.freeze({ CLEAN: 0, VERDICT: 1, USAGE: 2, UNREAD: 3 });
const PREFIX = "dependency-window-gate: ";
const USAGE = Object.freeze([
  "usage: node scripts/testing/dependency-window-gate.mjs [--base <ref>] [--root <dir>] [--instant <iso>] [--lags <file>] [--pulls <file>]",
  "       node scripts/testing/dependency-window-gate.mjs --record [--take <name>=<pull>]... [--leave <name>=<reason>]... [--supersedes <row> --reason <text>] [--root <dir>] [--instant <iso>] [--lags <file>] [--pulls <file>]",
]);
/** How much of a line another program printed is passed on, so one line never floods the log. */
const LINE_LIMIT = 200;
const DEFAULT_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HOLDS_GATE = fileURLToPath(new URL("./holds-gate.mjs", import.meta.url));
const RECORD_COMMAND = "node scripts/testing/dependency-window-gate.mjs --record";

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
/** The staleness budget of ADR-0036, point 3, which the holds gate counts. */
const BUDGET_DAYS = 30;
/** A lag this far into its budget when a week opens has its budget end before the next window. */
const LAST_WINDOW_DAYS = BUDGET_DAYS - WEEK_DAYS;
/** Tuesday, as `Date.prototype.getUTCDay` numbers it. */
const OPENING_WEEKDAY = 2;
/** GitHub's largest page: a listing that fills it may leave an open pull request past it. */
const PULL_PAGE = 100;
/**
 * The one call R6 makes. `--jq` keeps the number of each open pull request alone: a whole pull
 * request object runs to kilobytes, and a page of them would overflow the output `createGh` reads.
 */
const OPEN_PULLS_CALL = Object.freeze([
  "api",
  `repos/{owner}/{repo}/pulls?state=open&per_page=${String(PULL_PAGE)}`,
  "--jq",
  "map({number})",
]);

const ROW_NAME = /^(\d{4}-\d{2}-\d{2})-window(?:-[2-9]|-[1-9]\d+)?\.json$/;
const ROW_NAME_FORM = "<YYYY-MM-DD>-window[-<n>].json";
/** The instant as `Date.prototype.toISOString` writes it, which every row and document holds. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The instant `--instant` accepts: UTC always, so no time zone of the machine reads into it. */
const FLAG_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const TAKE = /^([^=]+)=([1-9]\d*)$/;
const SUPERSEDED_BY = /^- \*\*Superseded by\*\*: (.*)$/m;
const SUCCESSOR = /\bADR-\d{4}\b/;
const NO_SUCCESSOR = "—";

const ROW_KEYS = Object.freeze(["version", "instant", "updates"]);
const CORRECTION_KEYS = Object.freeze(["version", "instant", "supersedes", "reason", "updates"]);
const ENTRY_KEYS = Object.freeze(["name", "installed", "target", "maturedAt", "days"]);
const DOCUMENT_KEYS = Object.freeze(["version", "instant", "complete", "packages"]);
const PACKAGE_KEYS = Object.freeze(["name", "installed", "target", "state"]);
const LAG_KEYS = Object.freeze([...PACKAGE_KEYS, "maturedAt", "days", "heldBy"]);
const LAG_STATES = new Set(["within-budget", "held", "undocumented"]);
const STATES = new Set([...LAG_STATES, "at-latest", "at-or-above", "absent", "no-mature"]);
const VALUED_FLAGS = new Set([
  "--root",
  "--base",
  "--instant",
  "--lags",
  "--pulls",
  "--supersedes",
  "--reason",
  "--take",
  "--leave",
]);
const RECORD_FLAGS = Object.freeze(["--take", "--leave", "--supersedes", "--reason"]);
/** Fails on a byte sequence that is not UTF-8, and keeps a byte order mark, which JSON refuses. */
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** @typedef {{ exitCode: number, stdout: string[], stderr: string[] }} Outcome */
/**
 * @typedef {object} Lag A package the measurement reads as a lag.
 * @property {string} name
 * @property {string} installed
 * @property {string} target
 * @property {string} maturedAt The maturity instant, in ISO form.
 * @property {number} matured The same instant, in epoch milliseconds.
 * @property {number} days
 * @property {string | null} heldBy The `Package` cell of the hold row that covers it.
 */
/**
 * @typedef {object} Measurement
 * @property {number} instant Epoch milliseconds measured at.
 * @property {Lag[]} lags Sorted by name.
 */
/**
 * @typedef {object} Entry One update of a row.
 * @property {string} name
 * @property {string} installed
 * @property {string} target
 * @property {string} maturedAt
 * @property {number} days
 * @property {{ pull: number }} [taken]
 * @property {{ reason: string, hold?: string }} [left]
 */
/**
 * @typedef {object} HistoryRow A row of the history, as read.
 * @property {string} name Its file name.
 * @property {string} file Its path from the root.
 * @property {number} instant Epoch milliseconds.
 * @property {number} week The opening of its week, in epoch milliseconds.
 * @property {string | undefined} supersedes The file name of the row it corrects.
 * @property {Entry[]} updates
 */
/**
 * @typedef {object} History
 * @property {HistoryRow[]} rows Sorted by file name.
 * @property {string[]} problems The R1 verdicts; empty when every entry is a row.
 */
/**
 * @typedef {object} Options
 * @property {boolean} record
 * @property {string} root
 * @property {string | undefined} base
 * @property {number | undefined} now The instant `--instant` gives, in epoch milliseconds.
 * @property {string | undefined} lags
 * @property {string | undefined} pulls
 * @property {string | undefined} supersedes
 * @property {string | undefined} reason
 * @property {{ name: string, pull: number }[]} takes
 * @property {{ name: string, reason: string }[]} leaves
 */
/**
 * @typedef {object} RowRequest A row `createRow` puts in the history.
 * @property {string} directory The history's directory.
 * @property {string} day The UTC day of the row's instant, `YYYY-MM-DD`.
 * @property {number} copies How many names of that day the row may take, in order:
 *   `<day>-window.json`, then `<day>-window-2.json` and on.
 * @property {string} text The row's text.
 * @property {string} counts What the recorded line says the row holds.
 */
/**
 * @typedef {Pick<typeof import("node:fs"), "openSync" | "writeFileSync" | "fsyncSync" |
 *   "closeSync" | "linkSync" | "unlinkSync">} RowFileSystem The operations `createRow` calls.
 */

/** @type {(error: unknown) => string} */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** @type {(error: unknown) => string} */
const codeOf = (error) =>
  error instanceof Error && "code" in error && typeof error.code === "string"
    ? error.code
    : messageOf(error);

/** @type {(left: string, right: string) => number} */
const byText = (left, right) => (left < right ? -1 : Number(left > right));

/** @type {(names: readonly string[]) => string} */
const joinAnd = (names) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;

/** @type {(value: unknown) => value is string} */
const isText = (value) => typeof value === "string" && value.trim() !== "";

/** @type {(value: unknown) => value is number} */
const isPositiveInteger = (value) =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;

/** @type {(keys: readonly string[], expected: readonly string[]) => boolean} */
const sameKeys = (keys, expected) => keys.join("\n") === expected.join("\n");

/** @type {(keys: readonly string[]) => string} */
const keyList = (keys) => (keys.length === 0 ? "(none)" : keys.join(", "));

/** @type {(instant: number) => string} */
const iso = (instant) => new Date(instant).toISOString();

/** @type {(instant: number) => string} */
const utcDay = (instant) => iso(instant).slice(0, "YYYY-MM-DD".length);

/** @type {(from: number, to: number) => number} */
const daysBetween = (from, to) => Math.floor((to - from) / DAY_MS);

/**
 * @description Writes every control character (C0, DEL and C1) as its `\uXXXX` escape, so a value
 *   a flag, a row or another program carries can reach a line of output and never act on the
 *   terminal that shows it or start a line of its own.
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
 * @returns {string} Its first line that holds text, cut at `LINE_LIMIT` characters; empty when it
 *   printed none.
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
 * @param {string} expected
 * @param {string} actual
 * @returns {number} The first line, counted from 1, on which the two texts differ.
 */
function firstDifferentLine(expected, actual) {
  const wanted = expected.split("\n");
  const found = actual.split("\n");
  let index = 0;
  while (index < wanted.length && index < found.length && wanted[index] === found[index]) {
    index += 1;
  }
  return index + 1;
}

/**
 * @description The text of a row: the form `--record` writes, and the only one R1 reads. It is
 *   `JSON.stringify` with two spaces and one final newline, the bytes Prettier keeps under this
 *   repository's configuration, so the formatting a commit hook runs on staged JSON leaves a row as
 *   it was written.
 * @param {Readonly<Record<string, unknown>>} row The row, its keys in the row's order.
 * @returns {string}
 */
function rowText(row) {
  return `${JSON.stringify(row, null, 2)}\n`;
}

/**
 * @description The opening of the week that holds an instant: the latest Tuesday 00:00:00.000Z at
 *   or before it.
 * @param {number} instant Epoch milliseconds.
 * @returns {number} Epoch milliseconds.
 */
export function weekOpening(instant) {
  const day = Math.floor(instant / DAY_MS) * DAY_MS;
  const sinceOpening = (new Date(day).getUTCDay() - OPENING_WEEKDAY + WEEK_DAYS) % WEEK_DAYS;
  return day - sinceOpening * DAY_MS;
}

/**
 * @param {unknown} value
 * @returns {number | null} The instant a row or a document holds, in epoch milliseconds, when it is
 *   written exactly as `toISOString` writes it; `null` otherwise.
 */
function instantOf(value) {
  if (typeof value !== "string" || !ISO_INSTANT.test(value)) return null;
  const instant = Date.parse(value);
  return Number.isNaN(instant) || iso(instant) !== value ? null : instant;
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

/** @type {(code: number, lines: readonly string[]) => Outcome} */
const failed = (code, lines) => ({
  exitCode: code,
  stdout: [],
  stderr: lines.map((line) => `${PREFIX}${line}`),
});

/** @type {(problem: string) => Outcome} */
const usageOutcome = (problem) => ({
  exitCode: EXIT.USAGE,
  stdout: [],
  stderr: [`${PREFIX}${problem}`, ...USAGE],
});

/**
 * @description The outcome of a run that judged what it could: exit 1 when a rule is red, with the
 *   inputs it could not read named after the verdicts, and exit 3 only when no rule is red and an
 *   input could not be read.
 * @param {readonly string[]} verdicts
 * @param {readonly string[]} unread
 * @returns {Outcome | null} `null` when there is neither.
 */
function outcomeOf(verdicts, unread) {
  if (verdicts.length > 0) return failed(EXIT.VERDICT, [...verdicts, ...unread]);
  return unread.length > 0 ? failed(EXIT.UNREAD, unread) : null;
}

/**
 * @param {Map<string, string>} decided Each name a decision flag named, with that flag.
 * @param {string} name
 * @param {string} flag `--take` or `--leave`.
 * @returns {string | null} Why the name cannot take this decision, or `null`.
 */
function secondDecision(decided, name, flag) {
  const previous = decided.get(name);
  decided.set(name, flag);
  if (previous === undefined) return null;
  return previous === flag
    ? `${name} is named twice by ${flag}: a lag has one decision`
    : `${name} is named by --take and by --leave: a lag has one decision`;
}

/**
 * @description Reads the command line. Every flag but `--record` takes one value, `--take` and
 *   `--leave` may repeat, and every other flag is given at most once.
 * @param {readonly string[]} argv The arguments after the script.
 * @returns {{ options: Options } | { problem: string }} The options, or the usage error.
 */
function parseArguments(argv) {
  /** @type {Map<string, string>} */
  const single = new Map();
  /** @type {Map<string, string>} */
  const decided = new Map();
  /** @type {Options["takes"]} */
  const takes = [];
  /** @type {Options["leaves"]} */
  const leaves = [];
  /** @type {string[]} */
  const given = [];
  let record = false;
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    given.push(flag);
    if (flag === "--record") {
      if (record) return { problem: "--record is given twice" };
      record = true;
      continue;
    }
    if (!VALUED_FLAGS.has(flag)) return { problem: `${flag} is not a flag of this command` };
    const value = argv[index + 1];
    if (value === undefined || value === "" || value.startsWith("--")) {
      return { problem: `${flag} needs a value` };
    }
    index += 1;
    if (flag === "--take") {
      const match = TAKE.exec(value);
      const pull = Number(match?.[2]);
      if (match === null || !isPositiveInteger(pull)) {
        return {
          problem: `--take ${value} is not <name>=<pull>, the pull request a positive integer`,
        };
      }
      const name = match[1] ?? "";
      if (escapeControls(name) !== name) {
        return { problem: `--take ${value}: a package name holds no control character` };
      }
      const twice = secondDecision(decided, name, flag);
      if (twice !== null) return { problem: twice };
      takes.push({ name, pull });
    } else if (flag === "--leave") {
      const separator = value.indexOf("=");
      const name = value.slice(0, separator);
      const reason = value.slice(separator + 1);
      if (separator < 1 || !isText(reason)) {
        return { problem: `--leave ${value} is not <name>=<reason>` };
      }
      if (escapeControls(name) !== name) {
        return { problem: `--leave ${value}: a package name holds no control character` };
      }
      const twice = secondDecision(decided, name, flag);
      if (twice !== null) return { problem: twice };
      leaves.push({ name, reason });
    } else if (single.has(flag)) {
      return { problem: `${flag} is given twice` };
    } else {
      single.set(flag, value);
    }
  }
  const recordOnly = given.find((flag) => RECORD_FLAGS.includes(flag));
  if (!record && recordOnly !== undefined) return { problem: `${recordOnly} belongs to --record` };
  if (record && single.has("--base")) {
    return { problem: "--base belongs to the gate, not to --record" };
  }
  const supersedes = single.get("--supersedes");
  const reason = single.get("--reason");
  if ((supersedes === undefined) !== (reason === undefined)) {
    return { problem: "--supersedes and --reason go together" };
  }
  if (supersedes !== undefined && !ROW_NAME.test(supersedes)) {
    return {
      problem: `--supersedes ${supersedes} is not the file name of a row, ${ROW_NAME_FORM}`,
    };
  }
  if (reason !== undefined && !isText(reason)) return { problem: "--reason holds no text" };
  const instant = single.get("--instant");
  const now = instant === undefined ? undefined : flagInstant(instant);
  if (now === null) {
    return {
      problem: `--instant ${String(instant)} is not an instant in UTC, <YYYY-MM-DD>T<hh:mm:ss>[.<ms>]Z`,
    };
  }
  const lags = single.get("--lags");
  if (lags !== undefined && now === undefined) {
    return { problem: "--lags needs --instant, the instant its measurement was taken at" };
  }
  return {
    options: {
      record,
      root: path.resolve(single.get("--root") ?? DEFAULT_ROOT),
      base: single.get("--base"),
      now,
      lags,
      pulls: single.get("--pulls"),
      supersedes,
      reason,
      takes,
      leaves,
    },
  };
}

/**
 * @description Reads the holds gate's `--json` document: version 1, complete, every package with
 *   the keys its state carries, every lag dated with the days that follow from its maturity.
 * @param {string} text
 * @param {string} where What the document is, for the lines that refuse it.
 * @returns {{ measurement: Measurement } | { unread: string[] }}
 */
function parseMeasurement(text, where) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { unread: [`${where} is not JSON`] };
  }
  const document = fieldsOf(data);
  if (document.version !== 1) return { unread: [`${where} is not version 1`] };
  const keys = Object.keys(document);
  if (!sameKeys(keys, DOCUMENT_KEYS)) {
    return {
      unread: [
        `${where} is not the holds gate's document: it holds ${keyList(keys)}, not ${DOCUMENT_KEYS.join(", ")}`,
      ],
    };
  }
  // Read before the packages: an incomplete document may hold a lag with no maturity instant.
  if (document.complete !== true) {
    return {
      unread: [
        `${where} is incomplete (complete: ${JSON.stringify(document.complete)}, not true), so the measurement is not whole and the lags it misses cannot be judged`,
      ],
    };
  }
  const read = lagsOf(document);
  if ("problem" in read) {
    return { unread: [`${where} is not the holds gate's document: ${read.problem}`] };
  }
  return read;
}

/**
 * @param {Record<string, unknown>} document A document of version 1 that holds the document's keys
 *   and says it is complete.
 * @returns {{ measurement: Measurement } | { problem: string }}
 */
function lagsOf(document) {
  const instant = instantOf(document.instant);
  if (instant === null) return { problem: "its instant is no ISO instant" };
  if (!Array.isArray(document.packages)) return { problem: "its packages are no list" };
  /** @type {Lag[]} */
  const lags = [];
  /** @type {Set<string>} */
  const names = new Set();
  for (const value of document.packages) {
    const entry = fieldsOf(value);
    const { name, state, installed, target, heldBy } = entry;
    if (!isText(name) || names.has(name)) {
      return { problem: "a package has no name, or the name of another" };
    }
    names.add(name);
    if (typeof state !== "string" || !STATES.has(state)) {
      return { problem: `${name} is in no state the holds gate writes` };
    }
    const lagging = LAG_STATES.has(state);
    const keys = lagging ? LAG_KEYS : PACKAGE_KEYS;
    if (!sameKeys(Object.keys(entry), keys)) {
      return { problem: `${name} holds ${keyList(Object.keys(entry))}, not ${keys.join(", ")}` };
    }
    if (!lagging) continue;
    const matured = instantOf(entry.maturedAt);
    const days = matured === null ? null : daysBetween(matured, instant);
    const hold = heldBy === null || isText(heldBy) ? heldBy : undefined;
    if (
      !isText(installed) ||
      !isText(target) ||
      matured === null ||
      days === null ||
      entry.days !== days ||
      hold === undefined
    ) {
      return {
        problem: `${name} is a lag without its installed version, its target, its maturity instant, the days that follow from it, or its hold row`,
      };
    }
    lags.push({ name, installed, target, maturedAt: iso(matured), matured, days, heldBy: hold });
  }
  lags.sort((left, right) => byText(left.name, right.name));
  return { measurement: { instant, lags } };
}

/**
 * @description Runs the holds gate in the root at `now`, with `--json` on a file inside a fresh
 *   scratch directory, reads the document once, and removes the directory. The holds gate's exit
 *   code is not the measurement: it exits 1 on its own verdicts and still writes the document.
 * @param {string} root
 * @param {number} now
 * @returns {{ measurement: Measurement } | { unread: string[] }}
 */
function measure(root, now) {
  const directory = mkdtempSync(path.join(tmpdir(), "dependency-window-"));
  try {
    const document = path.join(directory, "measurement.json");
    const run = spawnSync(
      process.execPath,
      [HOLDS_GATE, "--instant", iso(now), "--json", document],
      {
        cwd: root,
        encoding: "utf8",
        env: gitEnvironment(process.env),
        maxBuffer: 64 * 1024 * 1024,
      }
    );
    if (run.error !== undefined) {
      return { unread: [`the holds gate could not be run: ${run.error.message}`] };
    }
    /** @type {string} */
    let text;
    try {
      text = readFileSync(document, "utf8");
    } catch (error) {
      if (codeOf(error) !== "ENOENT") {
        return { unread: [`the holds gate's document could not be read (${codeOf(error)})`] };
      }
      const ended =
        run.status === null ? `signal ${String(run.signal)}` : `exit ${String(run.status)}`;
      return {
        unread: [
          `the holds gate wrote no document (${ended}), so nothing was measured`,
          ...run.stderr.split("\n").filter((line) => line !== ""),
        ],
      };
    }
    return parseMeasurement(text, "the holds gate's document");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * @description The measurement a run judges, and the instant it reads as now: the `--lags` file,
 *   which must have been taken at `--instant`, or a run of the holds gate at the clock's instant.
 *   A measurement that cannot be read is handed back as such, so the rules that need none are
 *   still judged; a stale one is a usage error.
 * @param {Options} options
 * @returns {{ now: number, measurement: Measurement } | { now: number, unread: string[] } |
 *   { usage: string }}
 */
function obtainMeasurement(options) {
  const now = options.now ?? Date.now();
  if (options.lags === undefined) {
    const measured = measure(options.root, now);
    if ("unread" in measured) return { now, unread: measured.unread };
    if (measured.measurement.instant !== now) {
      return {
        now,
        unread: [
          `the holds gate measured at ${iso(measured.measurement.instant)}, not at ${iso(now)}`,
        ],
      };
    }
    return { now, measurement: measured.measurement };
  }
  /** @type {string} */
  let text;
  try {
    text = readFileSync(options.lags, "utf8");
  } catch (error) {
    return {
      now,
      unread: [`the measurement ${options.lags} could not be read (${codeOf(error)})`],
    };
  }
  const read = parseMeasurement(text, `the measurement ${options.lags}`);
  if ("unread" in read) return { now, unread: read.unread };
  if (read.measurement.instant !== now) {
    return {
      usage: `--lags ${options.lags} was measured at ${iso(read.measurement.instant)}, not at --instant ${iso(now)}: a stale measurement is never read`,
    };
  }
  return { now, measurement: read.measurement };
}

/**
 * @param {unknown} value One update, as parsed.
 * @param {number} instant The row's instant.
 * @returns {{ entry: Entry } | { problem: string }}
 */
function parseEntry(value, instant) {
  const fields = fieldsOf(value);
  const { name, installed, target } = fields;
  const label = isText(name) ? name : "an update";
  const keys = Object.keys(fields);
  const decisions = keys.filter((key) => key === "taken" || key === "left");
  if (decisions.length > 1) {
    return { problem: `${label} is both taken and left: an update has one decision` };
  }
  const [decision] = decisions;
  if (decision === undefined) {
    return { problem: `${label} is neither taken nor left: an update has one decision` };
  }
  if (!sameKeys(keys, [...ENTRY_KEYS, decision])) {
    return {
      problem: `${label} has the keys ${keyList(keys)}, not ${ENTRY_KEYS.join(", ")} and its decision`,
    };
  }
  if (!isText(name) || !isText(installed) || !isText(target)) {
    return { problem: `${label} has no name, installed version or target` };
  }
  const matured = instantOf(fields.maturedAt);
  if (matured === null) {
    return { problem: `${name} has a maturedAt that is no ISO instant in UTC, to the millisecond` };
  }
  if (matured > instant) {
    return { problem: `${name} matured at ${iso(matured)}, after the row's instant` };
  }
  const days = daysBetween(matured, instant);
  if (fields.days !== days) {
    return {
      problem: `${name} counts ${String(JSON.stringify(fields.days))} days, but floor((instant − maturedAt) / 1 day) is ${String(days)}`,
    };
  }
  const measured = { name, installed, target, maturedAt: iso(matured), days };
  if (decision === "taken") {
    const taken = fieldsOf(fields.taken);
    if (!sameKeys(Object.keys(taken), ["pull"]) || !isPositiveInteger(taken.pull)) {
      return {
        problem: `${name} is taken by ${String(JSON.stringify(fields.taken))}: taken holds one pull request, a positive integer`,
      };
    }
    return { entry: { ...measured, taken: { pull: taken.pull } } };
  }
  const left = fieldsOf(fields.left);
  const { reason, hold } = left;
  const leftKeys = Object.keys(left);
  if (
    (!sameKeys(leftKeys, ["reason"]) && !sameKeys(leftKeys, ["reason", "hold"])) ||
    typeof reason !== "string"
  ) {
    return {
      problem: `${name} is left by ${String(JSON.stringify(fields.left))}: left holds its reason and, when a hold row covers the lag, its hold`,
    };
  }
  if (!isText(reason)) return { problem: `${name} is left with an empty reason` };
  if (hold === undefined) return { entry: { ...measured, left: { reason } } };
  if (!isText(hold)) return { problem: `${name} is left with an empty hold` };
  return { entry: { ...measured, left: { reason, hold } } };
}

/**
 * @description Reads one row: its keys in the row's order, version 1, an instant on the day its
 *   name carries, a correction's file name and reason, its updates sorted by name, each once, and
 *   last its text, which must be the one `--record` writes for what the row holds (`rowText`).
 *   `JSON.parse` keeps the last of two equal keys and orders keys by their first place, so only
 *   that comparison refuses a repeated key; it refuses other spacing and a stray byte too.
 * @param {string} text
 * @param {string} name The row's file name.
 * @param {string} file The row's path from the root.
 * @param {string} date The date its name carries.
 * @returns {{ row: HistoryRow } | { problem: string }}
 */
function parseRow(text, name, file, date) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: "is not JSON" };
  }
  const row = fieldsOf(data);
  const keys = Object.keys(row);
  if (!sameKeys(keys, ROW_KEYS) && !sameKeys(keys, CORRECTION_KEYS)) {
    return {
      problem: `has the keys ${keyList(keys)}, not ${ROW_KEYS.join(", ")}, or ${CORRECTION_KEYS.join(", ")} for a correction`,
    };
  }
  if (row.version !== 1)
    return { problem: `is version ${String(JSON.stringify(row.version))}, not 1` };
  const instant = instantOf(row.instant);
  if (instant === null)
    return { problem: "has an instant that is no ISO instant in UTC, to the millisecond" };
  if (utcDay(instant) !== date) {
    return {
      problem: `is dated ${date} by its name, but its instant ${iso(instant)} falls on ${utcDay(instant)} (UTC)`,
    };
  }
  const { supersedes, reason } = row;
  if (supersedes !== undefined && (typeof supersedes !== "string" || !ROW_NAME.test(supersedes))) {
    return { problem: `supersedes no file name of a row, ${ROW_NAME_FORM}` };
  }
  if (supersedes !== undefined && !isText(reason)) {
    return { problem: "gives no reason for its correction" };
  }
  const correction = typeof supersedes === "string" && isText(reason) ? { supersedes, reason } : {};
  if (!Array.isArray(row.updates)) return { problem: "holds no list of updates" };
  /** @type {Entry[]} */
  const updates = [];
  for (const value of row.updates) {
    const parsed = parseEntry(value, instant);
    if ("problem" in parsed) return parsed;
    const previous = updates.at(-1)?.name;
    if (previous !== undefined && parsed.entry.name <= previous) {
      return {
        problem: `${parsed.entry.name === previous ? `lists ${previous} twice` : `lists ${previous} before ${parsed.entry.name}`}: updates are sorted by name, each name once`,
      };
    }
    updates.push(parsed.entry);
  }
  const written = rowText({ version: 1, instant: iso(instant), ...correction, updates });
  if (written !== text) {
    return {
      problem: `is not in the form --record writes for what it holds, from line ${String(firstDifferentLine(written, text))}: a repeated key, another order, other spacing or another byte is never read`,
    };
  }
  return {
    row: {
      name,
      file,
      instant,
      week: weekOpening(instant),
      supersedes: typeof supersedes === "string" ? supersedes : undefined,
      updates,
    },
  };
}

/**
 * @description The rows that stand in each week: those no other row of the same week supersedes.
 * @param {readonly HistoryRow[]} rows
 * @returns {[number, HistoryRow[]][]} Each week that holds a row, by its opening, with the rows that
 *   stand in it, by file name.
 */
function standingByWeek(rows) {
  const superseded = new Set(
    rows.flatMap((row) =>
      rows.some(
        (other) => other !== row && other.week === row.week && other.supersedes === row.name
      )
        ? [row.name]
        : []
    )
  );
  /** @type {Map<number, HistoryRow[]>} */
  const weeks = new Map();
  for (const row of rows) {
    const standing = weeks.get(row.week) ?? [];
    if (!superseded.has(row.name)) standing.push(row);
    weeks.set(row.week, standing);
  }
  return [...weeks].sort(([left], [right]) => left - right);
}

/**
 * @param {readonly HistoryRow[]} rows
 * @returns {string[]} The R1 verdicts on what the rows say of each other.
 */
function supersessionProblems(rows) {
  /** @type {string[]} */
  const problems = [];
  /** @type {Map<string, string[]>} */
  const correctors = new Map();
  for (const row of rows) {
    const target = row.supersedes;
    if (target === undefined) continue;
    const corrected = rows.find((other) => other.name === target);
    if (target === row.name) {
      problems.push(`R1 ${row.file}: supersedes itself`);
    } else if (corrected === undefined) {
      problems.push(`R1 ${row.file}: supersedes ${target}, which is no row of the history`);
    } else if (corrected.week !== row.week) {
      problems.push(
        `R1 ${row.file}: supersedes ${target}, a row of the week opened ${iso(corrected.week)}: a correction stays in the week it corrects`
      );
    } else {
      if (corrected.instant > row.instant) {
        problems.push(`R1 ${row.file}: supersedes ${target}, a row later than itself`);
      }
      correctors.set(target, [...(correctors.get(target) ?? []), row.file]);
    }
  }
  for (const [target, files] of [...correctors].sort(([left], [right]) => byText(left, right))) {
    if (files.length > 1) {
      problems.push(
        `R1 ${HISTORY}/${target}: is superseded by ${joinAnd(files)}: a row is superseded at most once`
      );
    }
  }
  for (const [week, standing] of standingByWeek(rows)) {
    if (standing.length === 0) {
      problems.push(
        `R1 the week opened ${iso(week)} has no row that nothing supersedes: its corrections name each other`
      );
    } else if (standing.length > 1) {
      problems.push(
        `R1 the week opened ${iso(week)} has ${String(standing.length)} rows nothing supersedes, ${joinAnd(standing.map((row) => row.file))}: a correction names the row it supersedes`
      );
    }
  }
  return problems;
}

/**
 * @description Reads the history from the root's disk. A missing directory is an empty history;
 *   every entry must be a regular file named as a row, in UTF-8, that holds a row.
 * @param {string} root
 * @returns {History}
 */
export function readHistory(root) {
  /** @type {import("node:fs").Dirent[]} */
  let entries;
  try {
    entries = readdirSync(path.join(root, HISTORY), { withFileTypes: true });
  } catch (error) {
    if (codeOf(error) === "ENOENT") return { rows: [], problems: [] };
    return {
      rows: [],
      problems: [`R1 ${HISTORY} could not be read as a directory (${codeOf(error)})`],
    };
  }
  /** @type {HistoryRow[]} */
  const rows = [];
  /** @type {string[]} */
  const problems = [];
  for (const entry of entries.sort((left, right) => byText(left.name, right.name))) {
    const file = `${HISTORY}/${entry.name}`;
    const date = ROW_NAME.exec(entry.name)?.[1];
    if (date === undefined) {
      problems.push(`R1 ${file}: is not named ${ROW_NAME_FORM}, so it is no row of the history`);
      continue;
    }
    if (!entry.isFile()) {
      problems.push(`R1 ${file}: is not a regular file, so it is no row of the history`);
      continue;
    }
    /** @type {string} */
    let text;
    /** @type {Buffer} */
    let bytes;
    try {
      bytes = readFileSync(path.join(root, file));
    } catch (error) {
      problems.push(`R1 ${file}: could not be read (${codeOf(error)})`);
      continue;
    }
    try {
      text = UTF8.decode(bytes);
    } catch {
      problems.push(`R1 ${file}: is not UTF-8 text`);
      continue;
    }
    const parsed = parseRow(text, entry.name, file, date);
    if ("problem" in parsed) problems.push(`R1 ${file}: ${parsed.problem}`);
    else rows.push(parsed.row);
  }
  return { rows, problems: [...problems, ...supersessionProblems(rows)] };
}

/**
 * @param {readonly HistoryRow[]} rows
 * @param {number} now
 * @returns {string[]} The R2 verdicts.
 */
function futureVerdicts(rows, now) {
  return rows
    .filter((row) => row.instant > now)
    .map(
      (row) =>
        `R2 ${row.file}: its instant ${iso(row.instant)} is after now, ${iso(now)}: a row is never dated in the future`
    );
}

/**
 * @param {readonly HistoryRow[]} rows
 * @param {number} now
 * @returns {{ row: HistoryRow, opened: number } | null} The governing row and its week's opening:
 *   the row that stands in the latest week that has a row dated no later than now.
 */
function governingRow(rows, now) {
  const latest = standingByWeek(rows.filter((row) => row.instant <= now)).at(-1);
  if (latest === undefined) return null;
  const [opened, standing] = latest;
  const row = [...standing].sort((left, right) => left.instant - right.instant).at(-1);
  return row === undefined ? null : { row, opened };
}

/**
 * @param {string} root
 * @returns {string | null} The R0 verdict, or `null` while ADR-0036's weekly window stands.
 */
function deathVerdict(root) {
  /** @type {string} */
  let text;
  try {
    text = readFileSync(path.join(root, ADR), "utf8");
  } catch (error) {
    return `R0 ${ADR} could not be read (${codeOf(error)}), so the gate's death condition cannot be read`;
  }
  const successor = SUPERSEDED_BY.exec(text)?.[1]?.trim();
  if (successor === NO_SUCCESSOR) return null;
  if (successor !== undefined && SUCCESSOR.test(successor)) {
    return `R0 ${ADR} names ${successor} under "Superseded by": the weekly window is retired, so delete this gate (scripts/testing/dependency-window-gate.mjs), its history (${HISTORY}/) and its script check:dependency-window in package.json`;
  }
  return `R0 ${ADR} holds no "Superseded by" line that reads ${NO_SUCCESSOR} or names an ADR, so the gate's death condition cannot be read`;
}

/**
 * @param {unknown} error What `createGh`'s runner threw.
 * @returns {string} Why the call failed, in one line: the first line `gh` printed on stderr, else
 *   its exit status, else what kept it from running.
 */
function ghFailure(error) {
  const { stderr, status } = fieldsOf(error);
  const said = typeof stderr === "string" ? firstLine(stderr) : "";
  if (said !== "") return said;
  if (typeof status === "number") return `gh exited ${String(status)}`;
  return firstLine(messageOf(error));
}

/**
 * @description The open pull requests: the `--pulls` file when given, else one call of GitHub's
 *   CLI, which reads the repository from `GH_REPO` or from the working directory's remote. Both
 *   are a list of objects that each carry a pull request's `number`.
 * @param {string | undefined} file
 * @returns {{ open: Set<number> } | { unread: string[] }}
 */
function listOpenPulls(file) {
  const where =
    file === undefined ? "GitHub's open pull requests" : `the open pull requests ${file}`;
  /** @type {string} */
  let text;
  try {
    text = file === undefined ? createGh()(OPEN_PULLS_CALL) : readFileSync(file, "utf8");
  } catch (error) {
    return {
      unread: [
        file === undefined
          ? `${where} could not be listed: ${ghFailure(error)}`
          : `${where} could not be read (${codeOf(error)})`,
      ],
    };
  }
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { unread: [`${where} are not JSON`] };
  }
  if (!Array.isArray(data)) return { unread: [`${where} are no list`] };
  if (data.length >= PULL_PAGE) {
    return {
      unread: [
        `${where} fill the page of ${String(PULL_PAGE)}, so an open pull request could lie past it`,
      ],
    };
  }
  /** @type {Set<number>} */
  const open = new Set();
  for (const value of data) {
    const { number } = fieldsOf(value);
    if (!isPositiveInteger(number)) return { unread: [`${where} hold an entry with no number`] };
    open.add(number);
  }
  return { open };
}

/**
 * @description R7: every row of the base stays on the head byte for byte, and a row the head adds
 *   is dated inside the week that holds now.
 * @param {object} input
 * @param {string} input.root
 * @param {string} input.base
 * @param {readonly HistoryRow[]} input.rows The head's rows.
 * @param {number} input.now
 * @returns {{ verdicts: string[], unread: string[] }} The R7 verdicts, and what of the base or the
 *   head could not be read.
 */
function baseVerdicts({ root, base, rows, now }) {
  const git = createGit(root);
  const commit = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  if (commit.status !== 0) {
    return {
      verdicts: [],
      unread: [
        `the base ${base} does not resolve to a commit${commit.stderr === "" ? "" : `: ${commit.stderr}`}`,
      ],
    };
  }
  const listed = git(["ls-tree", "-r", "-z", commit.stdout.trim(), "--", `${HISTORY}/`]);
  if (listed.status !== 0) {
    return {
      verdicts: [],
      unread: [`the history of the base ${base} could not be listed: ${listed.stderr}`],
    };
  }
  /** @type {string[]} */
  const verdicts = [];
  /** @type {string[]} */
  const unread = [];
  /** @type {Set<string>} */
  const onBase = new Set();
  for (const item of listed.stdout.split("\0").filter((line) => line !== "")) {
    const tab = item.indexOf("\t");
    const object = item.slice(0, tab).split(" ")[2] ?? "";
    const file = item.slice(tab + 1);
    onBase.add(file);
    const shown = git(["cat-file", "blob", object]);
    if (shown.status !== 0) {
      unread.push(`${file} of the base ${base} could not be read: ${shown.stderr}`);
      continue;
    }
    const head = headOfBaseRow(root, file, shown.stdout);
    if ("unread" in head) unread.push(`${file} could not be read on the head (${head.unread})`);
    else if (head.change !== null) {
      verdicts.push(`R7 ${file}: a row the base ${base} holds, ${head.change}`);
    }
  }
  const opened = weekOpening(now);
  for (const row of rows) {
    if (onBase.has(row.file) || (row.instant >= opened && row.instant <= now)) continue;
    verdicts.push(
      `R7 ${row.file}: added against the base ${base} with its instant ${iso(row.instant)} outside the week that holds now, ${iso(opened)} to ${iso(now)}: a row is added in the week it records`
    );
  }
  return { verdicts, unread };
}

/**
 * @description What the head did with a row of the base. A directory in the row's place is a state
 *   of the tree, so it is a row rewritten, never an input that could not be read.
 * @param {string} root
 * @param {string} file The row's path from the root.
 * @param {string} baseText The row's text on the base.
 * @returns {{ change: string | null } | { unread: string }} The end of the R7 verdict, `null` when
 *   the row is kept byte for byte, or the code of a read that failed.
 */
function headOfBaseRow(root, file, baseText) {
  /** @type {string} */
  let head;
  try {
    head = readFileSync(path.join(root, file), "utf8");
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { change: "deleted on the head: a row is never deleted" };
    }
    if (code === "EISDIR") {
      return { change: "replaced on the head by a directory: a row is never rewritten" };
    }
    return { unread: code };
  }
  return { change: head === baseText ? null : "edited on the head: a row is never rewritten" };
}

/**
 * @description R4 to R6 over the governing row, and the last-window lags it takes, whose pull
 *   requests only the open listing can judge.
 * @param {Measurement} measurement
 * @param {{ row: HistoryRow, opened: number }} governing
 * @returns {{ r4: string[], r5: string[], r6: string[], taken: { lag: Lag, pull: number }[] }}
 */
function governingVerdicts(measurement, governing) {
  const { row, opened } = governing;
  const entries = new Map(row.updates.map((entry) => [entry.name, entry]));
  const lastWindow = opened - LAST_WINDOW_DAYS * DAY_MS;
  /** @type {string[]} */
  const r4 = [];
  /** @type {string[]} */
  const r5 = [];
  /** @type {string[]} */
  const r6 = [];
  /** @type {{ lag: Lag, pull: number }[]} */
  const taken = [];
  for (const lag of measurement.lags) {
    const entry = entries.get(lag.name);
    if (lag.matured <= opened && entry === undefined) {
      r4.push(
        `R4 ${row.file} has no entry for ${lag.name}, a lag due when its week opened ${iso(opened)}`
      );
    }
    if (entry !== undefined && entry.installed === lag.installed) {
      if (entry.maturedAt !== lag.maturedAt) {
        r5.push(
          `R5 ${row.file}: ${lag.name} ${lag.installed} matured at ${lag.maturedAt}, not at ${entry.maturedAt} as the row says`
        );
      }
      const hold = entry.left?.hold;
      if (hold !== undefined && hold !== lag.heldBy) {
        r5.push(
          `R5 ${row.file}: ${lag.name} is left with the hold row ${hold}, but ${lag.heldBy === null ? "no hold row covers it" : `the hold row that covers it is ${lag.heldBy}`}`
        );
      }
    }
    if (lag.matured > lastWindow || lag.heldBy !== null) continue;
    if (entry?.taken !== undefined) taken.push({ lag, pull: entry.taken.pull });
    else
      r6.push(
        lastWindowLine(lag, governing, entry === undefined ? "has no entry for it" : "leaves it")
      );
  }
  return { r4, r5, r6, taken };
}

/**
 * @param {Lag} lag
 * @param {{ row: HistoryRow, opened: number }} governing
 * @param {string} how What the governing row does with the lag.
 * @returns {string} The R6 verdict.
 */
function lastWindowLine(lag, governing, how) {
  return `R6 ${lag.name} was ${String(LAST_WINDOW_DAYS)} days or more into its budget when the week opened ${iso(governing.opened)} and no hold row names it, but ${governing.row.file} ${how}: its budget ends before the next window opens`;
}

/**
 * @description The gate: R0, then the measurement, the history and the base, then R3 to R6 once
 *   the measurement is read and R1 accepts the history, reading GitHub only for a last-window lag
 *   the governing row takes. What could not be read is named beside the verdicts.
 * @param {Options} options
 * @returns {Outcome} 0 clean, 1 a verdict, 2 a stale measurement, 3 an input it could not read
 *   and no verdict.
 */
export function runGate(options) {
  const death = deathVerdict(options.root);
  if (death !== null) return failed(EXIT.VERDICT, [death]);
  const obtained = obtainMeasurement(options);
  if ("usage" in obtained) return usageOutcome(obtained.usage);
  const { now } = obtained;
  /** @type {string[]} */
  const unread = "unread" in obtained ? [...obtained.unread] : [];
  const history = readHistory(options.root);
  const verdicts = [...history.problems, ...futureVerdicts(history.rows, now)];
  /** @type {string[]} */
  let r7 = [];
  if (options.base !== undefined) {
    const compared = baseVerdicts({
      root: options.root,
      base: options.base,
      rows: history.rows,
      now,
    });
    unread.push(...compared.unread);
    r7 = compared.verdicts;
  }

  const opened = weekOpening(now);
  const deadline = opened + GRACE_DAYS * DAY_MS;
  const measurement = "measurement" in obtained ? obtained.measurement : null;
  const due = measurement === null ? [] : measurement.lags.filter((lag) => lag.matured <= opened);
  const governing = governingRow(history.rows, now);
  if (measurement !== null && history.problems.length === 0) {
    const rowInWeek = history.rows.some((row) => row.instant >= opened && row.instant <= now);
    if (now >= deadline && due.length > 0 && !rowInWeek) {
      verdicts.push(
        `R3 the week opened ${iso(opened)} reached its deadline ${iso(deadline)} with ${joinAnd(due.map((lag) => lag.name))} due at its opening and no row dated inside it: run the window and record it (${RECORD_COMMAND})`
      );
    }
    if (governing !== null) {
      const judged = governingVerdicts(measurement, governing);
      verdicts.push(...judged.r4, ...judged.r5, ...judged.r6);
      if (judged.taken.length > 0) {
        const listing = listOpenPulls(options.pulls);
        if ("unread" in listing) unread.push(...listing.unread);
        else {
          for (const { lag, pull } of judged.taken) {
            if (listing.open.has(pull)) continue;
            verdicts.push(
              lastWindowLine(
                lag,
                governing,
                `takes it by #${String(pull)}, which is not an open pull request`
              )
            );
          }
        }
      }
    }
  }
  verdicts.push(...r7);
  const outcome = outcomeOf(verdicts, unread);
  if (outcome !== null) return outcome;
  if (measurement === null) return failed(EXIT.UNREAD, unread);
  return {
    exitCode: EXIT.CLEAN,
    stdout: [
      `${PREFIX}PASS`,
      `${PREFIX}week opened ${iso(opened)}, deadline ${iso(deadline)}, lags measured ${String(measurement.lags.length)}, due at the opening ${String(due.length)}`,
      `${PREFIX}governing row: ${governing === null ? "none" : governing.row.file}`,
      `${PREFIX}base: ${options.base ?? "none (R7 skipped)"}`,
    ],
    stderr: [],
  };
}

/**
 * @description The refusals of `--record` that the flags and the history give before a row exists.
 * @param {Options} options
 * @param {Measurement} measurement
 * @param {readonly HistoryRow[]} rows
 * @param {number} opened The opening of the week that holds now.
 * @returns {string[]}
 */
function recordRefusals(options, measurement, rows, opened) {
  /** @type {string[]} */
  const refusals = [];
  const standing = standingByWeek(rows.filter((row) => row.week === opened))
    .at(0)?.[1]
    .at(0);
  if (options.supersedes === undefined) {
    if (standing !== undefined) {
      refusals.push(
        `the week opened ${iso(opened)} already has ${standing.file}: a correction names it with --supersedes ${standing.name} --reason <text>`
      );
    }
  } else if (standing === undefined) {
    refusals.push(
      `--supersedes ${options.supersedes}: the week opened ${iso(opened)} has no row to supersede`
    );
  } else if (standing.name !== options.supersedes) {
    refusals.push(
      `--supersedes ${options.supersedes}: the row that stands for the week opened ${iso(opened)} is ${standing.file}`
    );
  }
  const lags = new Map(measurement.lags.map((lag) => [lag.name, lag]));
  for (const [flag, decisions] of /** @type {const} */ ([
    ["--take", options.takes],
    ["--leave", options.leaves],
  ])) {
    for (const { name } of decisions) {
      if (!lags.has(name))
        refusals.push(`${flag} ${name}: ${name} is no current lag of the measurement`);
    }
  }
  const decided = new Set([...options.takes, ...options.leaves].map((decision) => decision.name));
  for (const lag of measurement.lags) {
    if (lag.matured > opened || lag.heldBy !== null || decided.has(lag.name)) continue;
    refusals.push(
      `${lag.name} was due when the week opened ${iso(opened)} and has no decision: give --take ${lag.name}=<pull> or --leave ${lag.name}=<reason>`
    );
  }
  const lastWindow = opened - LAST_WINDOW_DAYS * DAY_MS;
  for (const { name } of options.leaves) {
    const lag = lags.get(name);
    if (lag === undefined || lag.matured > lastWindow || lag.heldBy !== null) continue;
    refusals.push(
      `--leave ${name}: ${name} was ${String(LAST_WINDOW_DAYS)} days or more into its budget when the week opened ${iso(opened)} and no hold row names it, so the gate would be red on this row: take it by an open pull request, or add its hold row`
    );
  }
  return refusals;
}

/**
 * @param {Measurement} measurement
 * @param {Options} options
 * @param {number} opened
 * @returns {Entry[]} The row's updates: every due lag and every lag a flag names, sorted by name.
 */
function decidedUpdates(measurement, options, opened) {
  const takes = new Map(options.takes.map(({ name, pull }) => [name, pull]));
  const leaves = new Map(options.leaves.map(({ name, reason }) => [name, reason]));
  /** @type {Entry[]} */
  const updates = [];
  for (const lag of measurement.lags) {
    const measured = {
      name: lag.name,
      installed: lag.installed,
      target: lag.target,
      maturedAt: lag.maturedAt,
      days: lag.days,
    };
    const pull = takes.get(lag.name);
    const reason = leaves.get(lag.name);
    const hold = lag.heldBy === null ? {} : { hold: lag.heldBy };
    if (pull !== undefined) updates.push({ ...measured, taken: { pull } });
    else if (reason !== undefined) updates.push({ ...measured, left: { reason, ...hold } });
    else if (lag.matured <= opened && lag.heldBy !== null) {
      updates.push({ ...measured, left: { reason: "held", hold: lag.heldBy } });
    }
  }
  return updates;
}

/**
 * What `link` answers on a file system that makes no hard link, whatever the name: a network,
 * FUSE or overlay mount may refuse one with any of them.
 */
const LINK_REFUSED = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]);

/**
 * Node's own operations, which `createRow` calls unless the suite hands it others.
 * @type {RowFileSystem}
 */
export const ROW_FILE_SYSTEM = Object.freeze({
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  linkSync,
  unlinkSync,
});

/**
 * @description Puts a row in the history whole or not at all, and never over an entry. The text
 *   goes to a sibling file of an unpredictable name, opened with `wx` so it neither follows nor
 *   replaces what is there, and flushed to the disk; the sibling is then hard-linked to the first
 *   free name of the day. A link fails when its name exists, so the row's name appears with the
 *   whole text or not at all, and two runs at once never take one name. The sibling is removed
 *   whether the row was written or not.
 * @param {RowRequest} row
 * @param {RowFileSystem} [fileSystem] The operations it calls; Node's own unless the suite hands
 *   it others to make one of them fail.
 * @returns {Outcome} 0 recorded, 1 every name of the day taken, 3 the row not written, or written
 *   with its sibling left in the history.
 */
export function createRow({ directory, day, copies, text, counts }, fileSystem = ROW_FILE_SYSTEM) {
  const sibling = `.${day}-window.${String(process.pid)}.${randomBytes(6).toString("hex")}.partial`;
  const staging = path.join(directory, sibling);
  /** @type {(error: unknown) => string} */
  const notWritten = (error) =>
    `the row for ${day} could not be written to ${HISTORY} (${codeOf(error)}), so none was recorded`;
  /** @type {number} */
  let descriptor;
  try {
    descriptor = fileSystem.openSync(staging, "wx");
  } catch (error) {
    return failed(EXIT.UNREAD, [notWritten(error)]);
  }
  /** @type {string[]} */
  const problems = [];
  try {
    try {
      fileSystem.writeFileSync(descriptor, text);
      fileSystem.fsyncSync(descriptor);
    } finally {
      fileSystem.closeSync(descriptor);
    }
  } catch (error) {
    problems.push(notWritten(error));
  }
  /** @type {string | null} */
  let name = null;
  for (let copy = 1; copy <= copies && name === null && problems.length === 0; copy += 1) {
    const candidate = `${day}-window${copy === 1 ? "" : `-${String(copy)}`}.json`;
    try {
      fileSystem.linkSync(staging, path.join(directory, candidate));
      name = candidate;
    } catch (error) {
      const code = codeOf(error);
      if (code === "EEXIST") continue;
      problems.push(
        LINK_REFUSED.has(code)
          ? `the file system of ${HISTORY} refuses hard links (${code}), so no row was recorded: --record needs one that accepts a hard link inside the history directory`
          : notWritten(error)
      );
    }
  }
  try {
    fileSystem.unlinkSync(staging);
  } catch (error) {
    // A sibling that is already gone leaves nothing in the history for R1 to refuse.
    if (codeOf(error) !== "ENOENT") {
      problems.push(
        `${HISTORY}/${sibling} could not be removed (${codeOf(error)}): it is no row, so R1 refuses the history until it is removed`
      );
    }
  }
  const recorded = name === null ? [] : [`${PREFIX}recorded ${HISTORY}/${name}: ${counts}`];
  if (problems.length > 0) return { ...failed(EXIT.UNREAD, problems), stdout: recorded };
  if (name === null) {
    return failed(EXIT.VERDICT, [
      `every name of a row for ${day} the history leaves free is taken: a row is never written over`,
    ]);
  }
  return { exitCode: EXIT.CLEAN, stdout: recorded, stderr: [] };
}

/**
 * @description `--record`: writes the row of the week that holds now from the measurement and the
 *   decisions the flags carry, whole or not at all, and never writes over a file. R0 is read first,
 *   and alone, as the gate reads it: a retired window takes no row.
 * @param {Options} options
 * @returns {Outcome} 0 recorded, 1 a refusal, 2 a stale measurement, 3 an input it could not read
 *   or a row it could not write, and no refusal.
 */
export function recordWindow(options) {
  const death = deathVerdict(options.root);
  if (death !== null) return failed(EXIT.VERDICT, [death]);
  const obtained = obtainMeasurement(options);
  if ("usage" in obtained) return usageOutcome(obtained.usage);
  const { now } = obtained;
  const history = readHistory(options.root);
  const refused = [...history.problems, ...futureVerdicts(history.rows, now)];
  if ("unread" in obtained) {
    return outcomeOf(refused, obtained.unread) ?? failed(EXIT.UNREAD, obtained.unread);
  }
  if (refused.length > 0) return failed(EXIT.VERDICT, refused);
  const { measurement } = obtained;
  const opened = weekOpening(now);
  const refusals = recordRefusals(options, measurement, history.rows, opened);
  if (options.takes.length > 0) {
    const listing = listOpenPulls(options.pulls);
    if ("unread" in listing) {
      return outcomeOf(refusals, listing.unread) ?? failed(EXIT.UNREAD, listing.unread);
    }
    const lags = new Set(measurement.lags.map((lag) => lag.name));
    for (const { name, pull } of options.takes) {
      if (!lags.has(name) || listing.open.has(pull)) continue;
      refusals.push(`--take ${name}=${String(pull)}: #${String(pull)} is not an open pull request`);
    }
  }
  if (refusals.length > 0) return failed(EXIT.VERDICT, refusals);

  const updates = decidedUpdates(measurement, options, opened);
  const correction =
    options.supersedes === undefined || options.reason === undefined
      ? {}
      : { supersedes: options.supersedes, reason: options.reason };
  const text = rowText({ version: 1, instant: iso(now), ...correction, updates });
  const directory = path.join(options.root, HISTORY);
  mkdirSync(directory, { recursive: true });
  const left = updates.filter((entry) => entry.left !== undefined);
  const counts = `${String(updates.length - left.length)} taken, ${String(left.length)} left (${String(left.filter((entry) => entry.left?.hold !== undefined).length)} held)`;
  return createRow({ directory, day: utcDay(now), copies: history.rows.length + 1, text, counts });
}

/**
 * @param {readonly string[]} argv
 * @param {NodeJS.ProcessEnv} environment
 * @returns {Outcome}
 */
function main(argv, environment) {
  const parsed = parseArguments(argv);
  if ("problem" in parsed) return usageOutcome(parsed.problem);
  const { options } = parsed;
  if (options.record) return recordWindow(options);
  const base = [options.base, environment["FITNESS_BASE_REF"]].find(
    (ref) => ref !== undefined && ref !== ""
  );
  return runGate({ ...options, base });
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
    outcome = main(process.argv.slice(2), process.env);
  } catch (error) {
    outcome = failed(EXIT.UNREAD, [`the run failed: ${messageOf(error)}`]);
  }
  // Every line is printed with its control characters escaped: a flag, a row or another program
  // may carry one, and none of them may start a line of its own or act on the reader's terminal.
  process.stdout.write(outcome.stdout.map((line) => `${escapeControls(line)}\n`).join(""));
  process.stderr.write(outcome.stderr.map((line) => `${escapeControls(line)}\n`).join(""));
  process.exitCode = outcome.exitCode;
}
