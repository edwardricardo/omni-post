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
 *   refused, never ignored. A row is never rewritten: a correction is a new row of the same week,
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
 *   `--record` writes one row for the week that holds now, opened with `wx`, so it never writes over
 *   a file; its name is built from the instant and the fixed slug alone. Every lag due at `T` needs
 *   a decision, `--take <name>=<pull>` or `--leave <name>=<reason>`; a lag a hold row covers is left
 *   by default, with the reason `held` and its hold. A lag not yet due enters only when a flag names
 *   it. It refuses, exit 1: a flag that names no current lag; a due lag with no decision; a `--take`
 *   whose pull request is not open, whatever the lag's age; a `--leave` of a last-window lag no hold
 *   row covers, since the gate would be red on the row it writes; a week that already has a row,
 *   unless `--supersedes` names the row that stands for it, with `--reason`; and a history R1 or R2
 *   refuses. It prints `recorded <path>: <n> taken, <m> left (<k> held)`.
 *
 *   THE GATE is red, exit 1, when:
 *   - R0: the `Superseded by` header line of ADR-0036 names an ADR, or reads neither `—` nor one.
 *     R0 is read first, and alone.
 *   - R1: a history entry is no row: an entry that is no regular file named as a row, text that is
 *     not UTF-8 or not JSON, not `version: 1`, a file date that is not the UTC day of the instant,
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
 *   - R7, against a base (`--base`, else `FITNESS_BASE_REF`): a row of the base is absent, or
 *     differs by a byte, on the head (the root's disk), or a row the head adds has its instant
 *     outside `[T(now), now]`.
 *   R6 reads GitHub only when a last-window lag no hold row covers is taken by the governing row:
 *   one call, `gh api repos/{owner}/{repo}/pulls?state=open&per_page=100`, its arguments an array,
 *   through the issue reminder's `createGh`; `--pulls <file>` hands that answer in as a file. A pull
 *   request that does not exist, is closed or is merged reads as not open, so no error text is
 *   parsed.
 *
 *   FAIL-CLOSED. A missing or empty history can only turn red, by R3: it never passes a week that has
 *   a due lag. Exit 3, which wins over 1 and prints the verdicts beside it, is what lies outside the
 *   tree and a retry can change: a measurement that is absent, is not the holds gate's version 1, or
 *   says `complete: false`; the open listing failing, unreadable, or filling its page of 100; a base
 *   that does not resolve or cannot be read. A malformed row is R1, exit 1, a state of the tree a
 *   retry meets unchanged. Exit 2 is a usage error, `--lags` without `--instant` or measured at
 *   another instant among them, so a stale measurement is never read in silence.
 *
 *   RESIDUAL LIMITS: (1) it measures the holds gate's population alone: a production dependency, and
 *   a Dependabot proposal outside that population, are not measured here (ADR-0036's scope); (2) R6
 *   proves the pull request is open, not that it bumps the package, and the holds gate still turns
 *   red at day 30 whatever a row says; (3) a `left.reason` is prose, which nothing reads; (4) with no
 *   base, on a push, on a schedule and by hand, R7 does not run; (5) from the deadline until the
 *   week's row merges, every push and every pull request is red, by R3 itself; (6) a week nobody
 *   works is red from its Thursday while a lag is due, and stays a visible hole in the history; (7) a
 *   clock set back by less than the distance to the newest row reads an earlier day, which R2 does
 *   not see.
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
 *   `--lags` is a holds gate document taken at that instant; `--pulls` is the open listing as
 *   GitHub answers it. Exit 0 clean or recorded, 1 a verdict or a refusal, 2 a usage error, 3 an
 *   input it could not read.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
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

const EXIT = Object.freeze({ CLEAN: 0, VERDICT: 1, USAGE: 2, UNREAD: 3 });
const PREFIX = "dependency-window-gate: ";
const USAGE = [
  "usage: node scripts/testing/dependency-window-gate.mjs [--base <ref>] [--root <dir>] [--instant <iso>] [--lags <file>] [--pulls <file>]",
  "       node scripts/testing/dependency-window-gate.mjs --record [--take <name>=<pull>]... [--leave <name>=<reason>]... [--supersedes <row> --reason <text>] [--root <dir>] [--instant <iso>] [--lags <file>] [--pulls <file>]",
].join("\n");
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
const OPEN_PULLS = `repos/{owner}/{repo}/pulls?state=open&per_page=${String(PULL_PAGE)}`;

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
  stderr: [`${PREFIX}${problem}`, USAGE],
});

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
  if (document.complete === false) {
    return {
      unread: [
        `${where} is incomplete (complete: false): a package was refused or a lag was not dated, so the lags it leaves out cannot be judged`,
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
 * @param {Record<string, unknown>} document A document of version 1.
 * @returns {{ measurement: Measurement } | { problem: string }}
 */
function lagsOf(document) {
  if (!sameKeys(Object.keys(document), DOCUMENT_KEYS) || document.complete !== true) {
    return {
      problem: `it holds ${keyList(Object.keys(document))}, not ${DOCUMENT_KEYS.join(", ")}`,
    };
  }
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
 * @param {Options} options
 * @returns {{ measurement: Measurement, now: number } | { outcome: Outcome }}
 */
function obtainMeasurement(options) {
  const now = options.now ?? Date.now();
  if (options.lags === undefined) {
    const measured = measure(options.root, now);
    if ("unread" in measured) return { outcome: failed(EXIT.UNREAD, measured.unread) };
    if (measured.measurement.instant !== now) {
      return {
        outcome: failed(EXIT.UNREAD, [
          `the holds gate measured at ${iso(measured.measurement.instant)}, not at ${iso(now)}`,
        ]),
      };
    }
    return { measurement: measured.measurement, now };
  }
  /** @type {string} */
  let text;
  try {
    text = readFileSync(options.lags, "utf8");
  } catch (error) {
    return {
      outcome: failed(EXIT.UNREAD, [
        `the measurement ${options.lags} could not be read (${codeOf(error)})`,
      ]),
    };
  }
  const read = parseMeasurement(text, `the measurement ${options.lags}`);
  if ("unread" in read) return { outcome: failed(EXIT.UNREAD, read.unread) };
  if (read.measurement.instant !== now) {
    return {
      outcome: usageOutcome(
        `--lags ${options.lags} was measured at ${iso(read.measurement.instant)}, not at --instant ${iso(now)}: a stale measurement is never read`
      ),
    };
  }
  return { measurement: read.measurement, now };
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
 *   name carries, a correction's file name and reason, and its updates sorted by name, each once.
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
  const { supersedes } = row;
  if (supersedes !== undefined && (typeof supersedes !== "string" || !ROW_NAME.test(supersedes))) {
    return { problem: `supersedes no file name of a row, ${ROW_NAME_FORM}` };
  }
  if (supersedes !== undefined && !isText(row.reason)) {
    return { problem: "gives no reason for its correction" };
  }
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
  return {
    row: { name, file, instant, week: weekOpening(instant), supersedes, updates },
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
    try {
      text = UTF8.decode(readFileSync(path.join(root, file)));
    } catch (error) {
      problems.push(`R1 ${file}: could not be read as UTF-8 (${codeOf(error)})`);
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
    return `R0 ${ADR} names ${successor} under "Superseded by": the weekly window is retired, so delete this gate (scripts/testing/dependency-window-gate.mjs), its history (${HISTORY}/), its script check:dependency-window, its step and block #59`;
  }
  return `R0 ${ADR} holds no "Superseded by" line that reads ${NO_SUCCESSOR} or names an ADR, so the gate's death condition cannot be read`;
}

/**
 * @description The open pull requests: the `--pulls` file when given, else one call of GitHub's
 *   CLI, which reads the repository from `GH_REPO` or from the working directory's remote.
 * @param {string | undefined} file
 * @returns {{ open: Set<number> } | { unread: string[] }}
 */
function listOpenPulls(file) {
  const where =
    file === undefined ? "GitHub's open pull requests" : `the open pull requests ${file}`;
  /** @type {string} */
  let text;
  try {
    text = file === undefined ? createGh()(["api", OPEN_PULLS]) : readFileSync(file, "utf8");
  } catch (error) {
    return {
      unread: [
        file === undefined
          ? `${where} could not be listed: ${messageOf(error)}`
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
 * @returns {{ verdicts: string[] } | { unread: string[] }}
 */
function baseVerdicts({ root, base, rows, now }) {
  const git = createGit(root);
  const commit = git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
  if (commit.status !== 0) {
    return {
      unread: [
        `the base ${base} does not resolve to a commit${commit.stderr === "" ? "" : `: ${commit.stderr}`}`,
      ],
    };
  }
  const listed = git(["ls-tree", "-r", "-z", commit.stdout.trim(), "--", `${HISTORY}/`]);
  if (listed.status !== 0) {
    return { unread: [`the history of the base ${base} could not be listed: ${listed.stderr}`] };
  }
  /** @type {string[]} */
  const verdicts = [];
  /** @type {Set<string>} */
  const onBase = new Set();
  for (const item of listed.stdout.split("\0").filter((line) => line !== "")) {
    const tab = item.indexOf("\t");
    const object = item.slice(0, tab).split(" ")[2] ?? "";
    const file = item.slice(tab + 1);
    onBase.add(file);
    const shown = git(["cat-file", "blob", object]);
    if (shown.status !== 0) {
      return { unread: [`${file} of the base ${base} could not be read: ${shown.stderr}`] };
    }
    /** @type {string | null} */
    let head = null;
    try {
      head = readFileSync(path.join(root, file), "utf8");
    } catch (error) {
      const code = codeOf(error);
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        return { unread: [`${file} could not be read on the head (${code})`] };
      }
    }
    if (head === null) {
      verdicts.push(
        `R7 ${file}: a row the base ${base} holds, deleted on the head: a row is never deleted`
      );
    } else if (head !== shown.stdout) {
      verdicts.push(
        `R7 ${file}: a row the base ${base} holds, edited on the head: a row is never rewritten`
      );
    }
  }
  const opened = weekOpening(now);
  for (const row of rows) {
    if (onBase.has(row.file) || (row.instant >= opened && row.instant <= now)) continue;
    verdicts.push(
      `R7 ${row.file}: added against the base ${base} with its instant ${iso(row.instant)} outside the week that holds now, ${iso(opened)} to ${iso(now)}: a row is added in the week it records`
    );
  }
  return { verdicts };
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
 *   R1 accepts the history, reading GitHub only for a last-window lag the governing row takes.
 * @param {Options} options
 * @returns {Outcome} 0 clean, 1 a verdict, 2 a stale measurement, 3 an input it could not read.
 */
export function runGate(options) {
  const death = deathVerdict(options.root);
  if (death !== null) return failed(EXIT.VERDICT, [death]);
  const obtained = obtainMeasurement(options);
  if ("outcome" in obtained) return obtained.outcome;
  const { measurement, now } = obtained;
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
    if ("unread" in compared) return failed(EXIT.UNREAD, [...compared.unread, ...verdicts]);
    r7 = compared.verdicts;
  }
  if (history.problems.length > 0) return failed(EXIT.VERDICT, [...verdicts, ...r7]);

  const opened = weekOpening(now);
  const deadline = opened + GRACE_DAYS * DAY_MS;
  const due = measurement.lags.filter((lag) => lag.matured <= opened);
  const rowInWeek = history.rows.some((row) => row.instant >= opened && row.instant <= now);
  if (now >= deadline && due.length > 0 && !rowInWeek) {
    verdicts.push(
      `R3 the week opened ${iso(opened)} reached its deadline ${iso(deadline)} with ${joinAnd(due.map((lag) => lag.name))} due at its opening and no row dated inside it: run the window and record it (${RECORD_COMMAND})`
    );
  }
  const governing = governingRow(history.rows, now);
  if (governing !== null) {
    const judged = governingVerdicts(measurement, governing);
    verdicts.push(...judged.r4, ...judged.r5, ...judged.r6);
    if (judged.taken.length > 0) {
      const listing = listOpenPulls(options.pulls);
      if ("unread" in listing) return failed(EXIT.UNREAD, [...listing.unread, ...verdicts, ...r7]);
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
  verdicts.push(...r7);
  if (verdicts.length > 0) return failed(EXIT.VERDICT, verdicts);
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
 * @description `--record`: writes the row of the week that holds now from the measurement and the
 *   decisions the flags carry, and never writes over a file.
 * @param {Options} options
 * @returns {Outcome} 0 recorded, 1 a refusal, 2 a stale measurement, 3 an input it could not read.
 */
export function recordWindow(options) {
  const obtained = obtainMeasurement(options);
  if ("outcome" in obtained) return obtained.outcome;
  const { measurement, now } = obtained;
  const history = readHistory(options.root);
  const refused = [...history.problems, ...futureVerdicts(history.rows, now)];
  if (refused.length > 0) return failed(EXIT.VERDICT, refused);
  const opened = weekOpening(now);
  const refusals = recordRefusals(options, measurement, history.rows, opened);
  if (options.takes.length > 0) {
    const listing = listOpenPulls(options.pulls);
    if ("unread" in listing) return failed(EXIT.UNREAD, [...listing.unread, ...refusals]);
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
  const text = `${JSON.stringify({ version: 1, instant: iso(now), ...correction, updates }, null, 2)}\n`;
  const directory = path.join(options.root, HISTORY);
  mkdirSync(directory, { recursive: true });
  const left = updates.filter((entry) => entry.left !== undefined);
  const counts = `${String(updates.length - left.length)} taken, ${String(left.length)} left (${String(left.filter((entry) => entry.left?.hold !== undefined).length)} held)`;
  for (let copy = 1; copy <= history.rows.length + 1; copy += 1) {
    const name = `${utcDay(now)}-window${copy === 1 ? "" : `-${String(copy)}`}.json`;
    /** @type {number} */
    let descriptor;
    try {
      descriptor = openSync(path.join(directory, name), "wx");
    } catch (error) {
      if (codeOf(error) === "EEXIST") continue;
      return failed(EXIT.UNREAD, [`${HISTORY}/${name} could not be created (${codeOf(error)})`]);
    }
    try {
      writeFileSync(descriptor, text);
    } finally {
      closeSync(descriptor);
    }
    return {
      exitCode: EXIT.CLEAN,
      stdout: [`${PREFIX}recorded ${HISTORY}/${name}: ${counts}`],
      stderr: [],
    };
  }
  return failed(EXIT.VERDICT, [
    `every name of a row for ${utcDay(now)} the history leaves free is taken: a row is never written over`,
  ]);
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
  process.stdout.write(outcome.stdout.map((line) => `${line}\n`).join(""));
  process.stderr.write(outcome.stderr.map((line) => `${line}\n`).join(""));
  process.exitCode = outcome.exitCode;
}
