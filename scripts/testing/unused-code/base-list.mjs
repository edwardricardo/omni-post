// @ts-check
/**
 * @file base-list.mjs
 * @description What git tells of the commit a change starts from: the baseline that commit holds, so
 *   an entry written by hand is seen, and the files renamed since, so an entry follows its file and
 *   nothing else. The tree alone tells neither: another thing of the same name in another file is a
 *   new thing, not one that moved.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { gitEnvironment } from "../lib/git-environment.mjs";
import { messageOf } from "../lib/record-helpers.mjs";
import { LISTS } from "./lists.mjs";

/**
 * @param {string} root
 * @param {readonly string[]} args
 * @returns {string}
 */
const git = (root, args) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: gitEnvironment(),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });

/**
 * @description The baseline's text at a commit.
 * @param {string} root The repository's root.
 * @param {string} ref What names the commit.
 * @returns {{ value: string | null } | { error: string }} Its text, `null` when that commit has no
 *   baseline yet, or why it could not be read.
 */
export function baselineAt(root, ref) {
  try {
    const commit = git(root, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ]).trim();
    const held = git(root, ["ls-tree", "--name-only", commit, "--", LISTS.baseline]);
    return { value: held === "" ? null : git(root, ["show", `${commit}:${LISTS.baseline}`]) };
  } catch (error) {
    return { error: `the baseline of ${ref} could not be read: ${messageOf(error)}` };
  }
}

/**
 * @description The files git sees as renamed between a commit and the working tree, an untracked file
 *   aside: half of the text or more is the same. No limit of files is set, because past its default
 *   limit git finds no rename and says so in a warning alone.
 * @param {string} root The repository's root.
 * @param {string} ref What names the commit.
 * @returns {{ value: ReadonlyMap<string, string> } | { error: string }} Each old path with its new
 *   one, or why they could not be read.
 */
export function renamesSince(root, ref) {
  try {
    const commit = git(root, [
      "rev-parse",
      "--verify",
      "--end-of-options",
      `${ref}^{commit}`,
    ]).trim();
    const args = [
      "diff",
      "--find-renames=50%",
      "-l0",
      "--diff-filter=R",
      "--name-status",
      "-z",
      commit,
      "--",
    ];
    const fields = git(root, args).split("\0");
    /** @type {Map<string, string>} */
    const renames = new Map();
    // each rename is three fields: its score, the old path and the new one
    for (let index = 0; index + 2 < fields.length; index += 3) {
      renames.set(fields[index + 1] ?? "", fields[index + 2] ?? "");
    }
    return { value: renames };
  } catch (error) {
    return { error: `the renames since ${ref} could not be read: ${messageOf(error)}` };
  }
}
