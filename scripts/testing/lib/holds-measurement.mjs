// @ts-check
/**
 * @file holds-measurement.mjs
 * @description The holds gate's measurement as the dependency window's gate and the red check read
 *   it: one run of the gate with `--json` on a path inside a directory made for that run, one
 *   strict parser of the document it writes, and the history where the weekly window records what
 *   it did with the lags the measurement found. The document is read whole or refused: version 1,
 *   the keys `version`, `instant`, `complete` and `packages` in that order, `complete: true`, every
 *   package in a state the holds gate writes with the keys that state carries, and every lag dated
 *   with the days that follow from its maturity and the document's instant. A package in a state
 *   it does not know refuses the document, never passes as no lag.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gitEnvironment } from "./git-environment.mjs";
import { daysBetween, instantOf, iso } from "./instants.mjs";
import { fieldsOf } from "./issue-reminder.mjs";
import { codeOf } from "./terminal-text.mjs";

/** The dependency window's history, relative to the root. */
export const HISTORY = "scripts/testing/dependency-window-history";
/**
 * A row's file name: `<YYYY-MM-DD>-window.json`, or `-window-<n>.json` from 2 on when the day
 * already holds one; the first group is the day.
 */
export const ROW_NAME = /^(\d{4}-\d{2}-\d{2})-window(?:-[2-9]|-[1-9]\d+)?\.json$/;
/** The states of a package the measurement reads as a lag. */
const LAG_STATES = new Set(["within-budget", "held", "undocumented"]);
const STATES = new Set([...LAG_STATES, "at-latest", "at-or-above", "absent", "no-mature"]);
const DOCUMENT_KEYS = Object.freeze(["version", "instant", "complete", "packages"]);
const PACKAGE_KEYS = Object.freeze(["name", "installed", "target", "state"]);
const LAG_KEYS = Object.freeze([...PACKAGE_KEYS, "maturedAt", "days", "heldBy"]);
/** What a run of the holds gate may print before it is stopped, unless the caller bounds it. */
const OUTPUT_LIMIT = 64 * 1024 * 1024;

/**
 * @typedef {object} Lag A package the measurement reads as a lag.
 * @property {string} name
 * @property {string} installed
 * @property {string} target
 * @property {string} state `within-budget`, `held` or `undocumented`.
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
 * @typedef {{ ran: import("node:child_process").SpawnSyncReturns<string> } &
 *   ({ text: string } | { code: string })} HoldsRun What one run of the holds gate gave: how it
 *   ended, and its document's text or the code of the read that failed (`ENOENT` when it wrote
 *   none).
 */

/**
 * @description Whether a value holds text.
 * @param {unknown} value
 * @returns {value is string} True for a string with a character that is not white space.
 */
export function isText(value) {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * @description Whether an object's keys are exactly the expected ones, in their order.
 * @param {readonly string[]} keys
 * @param {readonly string[]} expected
 * @returns {boolean}
 */
export function sameKeys(keys, expected) {
  return keys.join("\n") === expected.join("\n");
}

/**
 * @description Keys, for a line that names them.
 * @param {readonly string[]} keys
 * @returns {string} The keys joined by commas, or `(none)`.
 */
export function keyList(keys) {
  return keys.length === 0 ? "(none)" : keys.join(", ");
}

/**
 * @description Reads the holds gate's `--json` document strictly.
 * @param {string} text
 * @param {string} where What the document is, for the lines that refuse it.
 * @returns {{ measurement: Measurement } | { unread: string[] }} The measurement, or why the
 *   document cannot be read, in one line.
 */
export function parseMeasurement(text, where) {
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
    lags.push({
      name,
      installed,
      target,
      state,
      maturedAt: iso(matured),
      matured,
      days,
      heldBy: hold,
    });
  }
  // Names are unique, so two lags never compare equal; the order is by UTF-16 code unit.
  lags.sort((left, right) => (left.name < right.name ? -1 : 1));
  return { measurement: { instant, lags } };
}

/**
 * @description Runs the holds gate in `root` with its arguments and then `--json` on a path inside
 *   a directory made for this run, reads the document once, and removes the directory: a run of
 *   that gate that measures nothing leaves the path as it was, so a path never serves two runs. The
 *   gate starts from an argument array, with no shell, and without the variables that would point
 *   git at another repository.
 * @param {object} input
 * @param {string} input.gate The holds gate's file.
 * @param {string} input.root Its working directory.
 * @param {readonly string[]} input.args Its arguments before `--json <path>`.
 * @param {string} input.prefix The start of the directory's name under the system's temporary
 *   directory.
 * @param {string} input.document The document's file name inside it.
 * @param {{ timeout?: number, maxBuffer?: number }} [input.limits] How long it may run and how much
 *   it may print; no bound of time and 64 MiB of output unless the caller gives others.
 * @returns {HoldsRun}
 */
export function runHoldsGate({ gate, root, args, prefix, document, limits = {} }) {
  const directory = mkdtempSync(path.join(tmpdir(), prefix));
  try {
    const target = path.join(directory, document);
    const ran = spawnSync(process.execPath, [gate, ...args, "--json", target], {
      cwd: root,
      encoding: "utf8",
      env: gitEnvironment(process.env),
      maxBuffer: limits.maxBuffer ?? OUTPUT_LIMIT,
      ...(limits.timeout === undefined ? {} : { timeout: limits.timeout }),
    });
    try {
      return { ran, text: readFileSync(target, "utf8") };
    } catch (error) {
      return { ran, code: codeOf(error) };
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
