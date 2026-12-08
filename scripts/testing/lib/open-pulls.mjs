// @ts-check
/**
 * @file open-pulls.mjs
 * @description The open pull requests as the dependency window's gate and the red check list them:
 *   one call of GitHub's CLI, its arguments an array, that keeps through `--jq` only what the
 *   caller needs of each pull request, since a page of whole pull request objects runs to
 *   megabytes; one reader of its answer, which refuses a full page rather than miss what lies past
 *   it; and a `gh` of the issue reminder's shape that runs with a directory of the caller's as its
 *   working directory, so it reads that checkout's repository wherever the command was started.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { fieldsOf } from "./issue-reminder.mjs";

/** GitHub's largest page: a listing that fills it may leave an open pull request past it. */
const PULL_PAGE = 100;

/** @typedef {import("./issue-reminder.mjs").Gh} Gh */
/** @typedef {{ number: number, fields: Record<string, unknown> }} OpenPull */
/**
 * @typedef {{ pulls: OpenPull[] } |
 *   { refusal: "not-json" | "not-a-list" | "full-page" | "no-number", why: string }} OpenPulls
 *   The pull requests, or the listing refused: `refusal` the fixed word of why it could not be
 *   read, and `why` the end of a sentence that starts with what the listing is.
 */

/**
 * @description Whether a value is a pull request's number.
 * @param {unknown} value
 * @returns {value is number} True for a positive safe integer.
 */
export function isPositiveInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/**
 * @description The one listing of the open pull requests.
 * @param {string} keep The `jq` object each pull request is reduced to, such as `{number}`.
 * @returns {readonly string[]} `gh`'s arguments.
 */
export function openPullsCall(keep) {
  return Object.freeze([
    "api",
    `repos/{owner}/{repo}/pulls?state=open&per_page=${String(PULL_PAGE)}`,
    "--jq",
    `map(${keep})`,
  ]);
}

/**
 * @description Reads the listing's answer: a JSON list shorter than a page, each entry an object
 *   with a pull request's number.
 * @param {string} text
 * @returns {OpenPulls} The pull requests, or the fixed word of the refusal and why.
 */
export function readOpenPulls(text) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { refusal: "not-json", why: "are not JSON" };
  }
  if (!Array.isArray(data)) return { refusal: "not-a-list", why: "are no list" };
  if (data.length >= PULL_PAGE) {
    return {
      refusal: "full-page",
      why: `fill the page of ${String(PULL_PAGE)}, so an open pull request could lie past it`,
    };
  }
  /** @type {OpenPull[]} */
  const pulls = [];
  for (const value of data) {
    const fields = fieldsOf(value);
    const { number } = fields;
    if (!isPositiveInteger(number)) {
      return { refusal: "no-number", why: "hold an entry with no number" };
    }
    pulls.push({ number, fields });
  }
  return { pulls };
}

/**
 * @description A `gh` of the issue reminder's shape that starts GitHub's CLI with `directory` as
 *   `gh`'s own working directory, so `gh` reads the repository of that directory's checkout and
 *   never the one the command was started in, and the process's working directory never moves.
 *   It does not call the reminder's `createGh`, which takes no working directory and is edited only
 *   under the Maintainer's grant; it starts `gh` as that runner does, the arguments an array,
 *   `encoding: "utf8"` and `stdio: ["ignore", "pipe", "pipe"]`, with `cwd` beside them.
 * @param {string} directory
 * @returns {Gh} A runner that returns the call's standard output and throws when it fails.
 */
export function ghIn(directory) {
  return (args) =>
    execFileSync("gh", [...args], {
      cwd: directory,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
}
