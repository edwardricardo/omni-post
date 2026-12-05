// @ts-check
/**
 * @file open-pulls.mjs
 * @description The open pull requests as the dependency window's gate and the red check list them:
 *   one call of GitHub's CLI, its arguments an array, that keeps through `--jq` only what the
 *   caller needs of each pull request, since a page of whole pull request objects runs to
 *   megabytes; one reader of its answer, which refuses a full page rather than miss what lies past
 *   it; and the issue reminder's `gh`, run with a directory of the caller's as its working
 *   directory, so it reads that checkout's repository wherever the command was started.
 * @layer infrastructure
 */
import { createGh, fieldsOf } from "./issue-reminder.mjs";

/** GitHub's largest page: a listing that fills it may leave an open pull request past it. */
const PULL_PAGE = 100;

/** @typedef {import("./issue-reminder.mjs").Gh} Gh */
/** @typedef {{ number: number, fields: Record<string, unknown> }} OpenPull */
/**
 * @typedef {{ pulls: OpenPull[] } |
 *   { unread: "not-json" | "not-a-list" | "full-page" | "no-number", why: string }} OpenPulls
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
 * @returns {OpenPulls} The pull requests, or why the answer was not read: a fixed word and the end
 *   of a sentence that starts with what the listing is.
 */
export function readOpenPulls(text) {
  /** @type {unknown} */
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { unread: "not-json", why: "are not JSON" };
  }
  if (!Array.isArray(data)) return { unread: "not-a-list", why: "are no list" };
  if (data.length >= PULL_PAGE) {
    return {
      unread: "full-page",
      why: `fill the page of ${String(PULL_PAGE)}, so an open pull request could lie past it`,
    };
  }
  /** @type {OpenPull[]} */
  const pulls = [];
  for (const value of data) {
    const fields = fieldsOf(value);
    const { number } = fields;
    if (!isPositiveInteger(number)) {
      return { unread: "no-number", why: "hold an entry with no number" };
    }
    pulls.push({ number, fields });
  }
  return { pulls };
}

/**
 * @description The issue reminder's `gh`, each call made with `directory` as the process's working
 *   directory and the previous one restored after it, so `gh` reads the repository of that
 *   directory's checkout and never the one the command was started in. The reminder's module is
 *   used as it is: it starts `gh` in the working directory, and a call is synchronous, so nothing
 *   else runs while the directory is changed.
 * @param {string} directory
 * @returns {Gh}
 */
export function ghIn(directory) {
  const gh = createGh();
  return (args) => {
    const previous = process.cwd();
    process.chdir(directory);
    try {
      return gh(args);
    } finally {
      process.chdir(previous);
    }
  };
}
