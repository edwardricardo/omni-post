// @ts-check
/**
 * @file lists.mjs
 * @description The two lists the gate compares its findings with, and the comparison.
 *
 *   `baseline.json` holds what the repository already had unused, by group and file. It only
 *   shrinks: a finding it does not hold fails, and an entry that no longer matches a finding fails
 *   too, so it leaves the list in the change that settled it.
 *
 *   `declared.json` holds what is in use and no detector can see. Each entry gives a reason and one
 *   of three proofs, read on every run: `evidence`, a tracked file outside the tests and the text in it
 *   that shows the use, the canon's sentence that gives tests a double included; `plan`, the id of
 *   an open record of the plan that will use the thing; or `decision`, the id of a record a decision
 *   closed, which says the thing stays with no use. When the record of `plan` closes, the entry
 *   stops standing for anything and fails: by then the thing is used, or it leaves. That is how a
 *   route lands before its screen.
 * @layer infrastructure
 */
import { byCodeUnit, isObject } from "../lib/record-helpers.mjs";
import { GROUPS, identityOf } from "./findings.mjs";

/** @typedef {import("./findings.mjs").Finding} Finding */
/** @typedef {{ group: string, file: string, key: string }} Entry */
/** @typedef {Entry & { reason: string, evidence?: { file: string, text: string }, plan?: string, decision?: string }} Declaration */

/**
 * @typedef {object} Sources
 * @property {ReadonlySet<string>} tracked The files the repository tracks.
 * @property {(file: string) => string | null} read The text of a file that is in the repository
 *   itself, or nothing: a link is not followed.
 * @property {(id: string) => string[]} planStates The state of each record of the plan with an id.
 */

/** Where the lists are, from the repository's root. */
export const LISTS = Object.freeze({
  baseline: "scripts/testing/unused-code/baseline.json",
  declared: "scripts/testing/unused-code/declared.json",
});

const REASON_WORDS = 4;
const EVIDENCE_LENGTH = 4;
const ENVIRONMENT_FILE = /(^|\/)\.env[^/]*$/;
const TEST_FILE =
  /\.(test|spec|test-d|bench|stories)\.[mc]?[jt]sx?$|(^|\/)(__tests__|__mocks__|tests?|e2e|fixtures|stories)\//;
const OPEN_STATES = new Set(["open", "in progress"]);
const DECIDED = "closed-by-decision";

/** @type {(value: unknown) => value is string} */
const isText = (value) => typeof value === "string" && value.trim().length > 0;

/**
 * @description Reads the baseline's shape: `{ "<group>": { "<file>": ["<key>", …] } }`.
 * @param {unknown} document The parsed file.
 * @returns {{ entries: Entry[], errors: string[] }} Its entries, and each part that is no entry.
 */
export function parseBaseline(document) {
  /** @type {Entry[]} */
  const entries = [];
  /** @type {string[]} */
  const errors = [];
  if (!isObject(document)) return { entries, errors: [`${LISTS.baseline} is not an object`] };
  for (const [group, files] of Object.entries(document)) {
    if (!GROUPS.some((known) => known === group) || !isObject(files)) {
      errors.push(`${LISTS.baseline}: ${group} is no group with its files`);
      continue;
    }
    for (const [file, keys] of Object.entries(files)) {
      if (!Array.isArray(keys) || keys.length === 0 || !keys.every(isText)) {
        errors.push(`${LISTS.baseline}: ${group} ${file} holds no list of names`);
      } else entries.push(...keys.map((key) => ({ group, file, key })));
    }
  }
  return { entries, errors: [...errors, ...repeated(entries, LISTS.baseline)] };
}

/**
 * @description Reads the declarations' shape: a list of entries, each with its reason and one proof.
 * @param {unknown} document The parsed file.
 * @returns {{ entries: Declaration[], errors: string[] }}
 */
export function parseDeclared(document) {
  if (!Array.isArray(document)) return { entries: [], errors: [`${LISTS.declared} is not a list`] };
  /** @type {Declaration[]} */
  const entries = [];
  /** @type {string[]} */
  const errors = [];
  document.forEach((entry, index) => {
    const problem = declarationProblem(entry);
    if (problem === undefined) entries.push(entry);
    else errors.push(`${LISTS.declared}: entry ${String(index + 1)} ${problem}`);
  });
  return { entries, errors: [...errors, ...repeated(entries, LISTS.declared)] };
}

/**
 * @param {unknown} entry
 * @returns {string | undefined}
 */
function declarationProblem(entry) {
  if (!isObject(entry)) return "is not an object";
  const { group, file, key, reason, evidence, plan, decision, ...others } = entry;
  const [unknown] = Object.keys(others);
  if (unknown !== undefined) return `carries the unknown field ${unknown}`;
  if (!GROUPS.some((known) => known === group)) return "names no group";
  if (!isText(file) || !isText(key)) return "names no file and key";
  if (!isText(reason) || reason.trim().split(/\s+/).length < REASON_WORDS) {
    return `gives no reason of ${String(REASON_WORDS)} words or more`;
  }
  if ([evidence, plan, decision].filter((proof) => proof !== undefined).length !== 1) {
    return "needs one proof: evidence, plan or decision";
  }
  if (evidence === undefined) {
    return isText(plan ?? decision) ? undefined : "names no record of the plan";
  }
  if (!isObject(evidence) || !isText(evidence["file"]) || !isText(evidence["text"])) {
    return "has evidence with no file and text";
  }
  return evidence["text"].trim().length < EVIDENCE_LENGTH ? "has evidence too short" : undefined;
}

/**
 * @param {readonly Entry[]} entries
 * @param {string} list
 * @returns {string[]}
 */
function repeated(entries, list) {
  const identities = entries.map(identityOf);
  return [...new Set(identities.filter((id, index) => identities.indexOf(id) !== index))].map(
    (id) => `${list}: ${id} is listed twice`
  );
}

/**
 * @description Why a declaration's proof does not hold today.
 * @param {Declaration} entry
 * @param {Sources} sources
 * @returns {string | undefined} Nothing when it holds.
 */
function proofProblem({ evidence, plan, decision }, sources) {
  const record = plan ?? decision;
  if (record !== undefined) {
    const states = sources.planStates(record);
    if (states.length !== 1) return `the plan holds ${String(states.length)} records ${record}`;
    const [state = ""] = states;
    const stands = plan === undefined ? state === DECIDED : OPEN_STATES.has(state);
    return stands ? undefined : `the plan's ${record} is ${state}`;
  }
  if (evidence === undefined) return "it carries no proof";
  const { file, text } = evidence;
  if (!sources.tracked.has(file) || ENVIRONMENT_FILE.test(file)) return `${file} is not tracked`;
  if (TEST_FILE.test(file)) return `${file} is a test, which is no use`;
  if (Object.values(LISTS).some((list) => list === file)) return `${file} is the gate's own list`;
  return sources.read(file)?.includes(text) === true ? undefined : `${file} does not hold its text`;
}

/**
 * @typedef {object} Verdict
 * @property {Finding[]} added Findings neither list holds.
 * @property {{ from: Entry, to: Finding }[]} moved Baseline entries whose file was renamed.
 * @property {Entry[]} settled Baseline entries with no finding, or that a declaration covers.
 * @property {string[]} declarations Declarations that no longer stand, each with why.
 */

/**
 * @param {Entry} entry
 * @param {ReadonlyMap<string, string>} renames
 * @returns {string} The entry's identity once its file has its new name.
 */
const identityAfter = (entry, renames) =>
  identityOf({ ...entry, file: renames.get(entry.file) ?? entry.file });

/**
 * @param {readonly Entry[]} settled
 * @param {readonly Finding[]} added
 * @param {ReadonlyMap<string, string>} renames
 * @returns {{ from: Entry, to: Finding }[]} Each entry whose file was renamed, with its finding there.
 */
function movesBetween(settled, added, renames) {
  const found = new Map(added.map((finding) => [identityOf(finding), finding]));
  return settled.flatMap((from) => {
    const to = renames.has(from.file) ? found.get(identityAfter(from, renames)) : undefined;
    return to === undefined ? [] : [{ from, to }];
  });
}

/**
 * @description Compares the findings with the two lists.
 * @param {readonly Finding[]} findings
 * @param {{ baseline: readonly Entry[], declared: readonly Declaration[] }} lists
 * @param {Sources} sources
 * @param {ReadonlyMap<string, string>} renames The files renamed since the change started.
 * @returns {Verdict}
 */
export function judge(findings, { baseline, declared }, sources, renames) {
  const found = new Set(findings.map(identityOf));
  const known = new Set(baseline.map(identityOf));
  const covered = new Set(declared.map(identityOf));
  const added = findings.filter((finding) => {
    const identity = identityOf(finding);
    return !known.has(identity) && !covered.has(identity);
  });
  const settled = baseline.filter((entry) => {
    const identity = identityOf(entry);
    return !found.has(identity) || covered.has(identity);
  });
  const moved = movesBetween(settled, added, renames);
  return {
    added: added.filter((finding) => !moved.some(({ to }) => to === finding)),
    moved,
    settled: settled.filter((entry) => !moved.some(({ from }) => from === entry)),
    declarations: declared.flatMap((entry) => {
      const identity = identityOf(entry);
      const problem = found.has(identity)
        ? proofProblem(entry, sources)
        : "the detectors no longer report it, so the entry leaves";
      return problem === undefined ? [] : [`${identity}: ${problem}`];
    }),
  };
}

/**
 * @description What a baseline holds that the base's did not, an entry whose file was renamed aside.
 * @param {readonly Entry[]} base The baseline of the commit the change starts from.
 * @param {readonly Entry[]} head The baseline of the change.
 * @param {ReadonlyMap<string, string>} renames The files renamed since that commit.
 * @returns {Entry[]} The entries written by hand.
 */
export function grownSince(base, head, renames) {
  const held = new Set(base.flatMap((entry) => [identityOf(entry), identityAfter(entry, renames)]));
  return head.filter((entry) => !held.has(identityOf(entry)));
}

/**
 * @description The baseline after a change: without what is settled, and with what moved under its
 *   new file. It never holds a thing it did not hold.
 * @param {readonly Entry[]} baseline
 * @param {Pick<Verdict, "moved" | "settled">} verdict
 * @returns {Record<string, Record<string, string[]>>} The document to write.
 */
export function updatedBaseline(baseline, { moved, settled }) {
  const leaving = new Set(settled.map(identityOf));
  const places = new Map(moved.map(({ from, to }) => [identityOf(from), to]));
  const entries = baseline
    .filter((entry) => !leaving.has(identityOf(entry)))
    .map((entry) => places.get(identityOf(entry)) ?? entry);
  return baselineDocument(
    entries.toSorted((one, other) => byCodeUnit(identityOf(one), identityOf(other)))
  );
}

/**
 * @param {readonly Entry[]} entries
 * @returns {Record<string, Record<string, string[]>>}
 */
function baselineDocument(entries) {
  /** @type {Record<string, Record<string, string[]>>} */
  const document = {};
  for (const { group, file, key } of entries) {
    const files = (document[group] ??= {});
    (files[file] ??= []).push(key);
  }
  return document;
}
