// @ts-check
/**
 * @file battery-change.mjs
 * @description What a branch changes, for the battery's steps that ask: the repository's root, the
 *   commit the branch is compared with, and the paths that differ from it. git is started with an
 *   argument list and answers in NUL-separated records, so a path that holds a space, a quote, a
 *   newline or a leading dash is one path here and never text a shell or a line reader splits.
 *   Every function throws when git does, with git's own words, so a caller cannot take an unread
 *   change for an empty one. It loads no package.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { gitEnvironment } from "./git-environment.mjs";

/** The main branch as the checkout last fetched it. */
const MAIN = "origin/main";
/** The bytes one listing may hold: every path of the repository several times over. */
const OUTPUT_CAP_BYTES = 64 * 1024 * 1024;

/**
 * @typedef {object} ChangedPath
 * @property {string} path Repository-relative.
 * @property {boolean} present Whether the path exists in the working tree; false for a deletion.
 */

/**
 * @param {readonly string[]} args
 * @param {string} cwd
 * @returns {string} What git printed on stdout.
 */
function git(args, cwd) {
  return execFileSync("git", [...args], {
    cwd,
    env: gitEnvironment(),
    encoding: "utf8",
    maxBuffer: OUTPUT_CAP_BYTES,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

/**
 * @function repositoryRoot
 * @description Finds the root of the checkout a directory belongs to.
 * @param {string} cwd
 * @returns {string} Its absolute path.
 */
export function repositoryRoot(cwd) {
  return git(["rev-parse", "--show-toplevel"], cwd).replace(/\n$/, "");
}

/**
 * @function baseCommit
 * @description Names the commit a branch is compared with: the one a caller names, or the merge base
 *   of `HEAD` and the main branch.
 * @param {string} root
 * @param {string} [named] A commit or a ref; empty or absent for the merge base.
 * @returns {string} The commit's full object name.
 */
export function baseCommit(root, named = "") {
  const ref = named === "" ? git(["merge-base", "HEAD", MAIN], root).trim() : named;
  return git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], root).trim();
}

/**
 * @function changedPaths
 * @description Lists what the working tree changes against a commit: every path added, modified or
 *   deleted since, committed or not, and every untracked path git does not ignore. A rename is its
 *   two paths, one gone and one present.
 * @param {string} root
 * @param {string} base The commit's object name.
 * @returns {ChangedPath[]} Each path once, in git's order.
 */
export function changedPaths(root, base) {
  const differing = git(["diff", "--name-status", "--no-renames", "-z", base, "--"], root)
    .split("\0")
    .filter((record) => record !== "");
  /** @type {Map<string, boolean>} */
  const paths = new Map();
  for (let index = 0; index < differing.length; index += 2) {
    paths.set(differing[index + 1] ?? "", differing[index] !== "D");
  }
  for (const file of git(["ls-files", "--others", "--exclude-standard", "-z"], root).split("\0")) {
    if (file !== "") paths.set(file, true);
  }
  return [...paths].map(([path, present]) => ({ path, present }));
}

/**
 * @function namedBase
 * @description Reads the one argument the battery's steps take, `--base <commit>`: the commit the
 *   battery computed for the whole run, so every step compares with the same one.
 * @param {readonly string[]} argv
 * @returns {string | null} The commit, empty when none is given, or null for any other argument.
 */
export function namedBase(argv) {
  if (argv.length === 0) return "";
  const [flag, commit] = argv;
  return argv.length === 2 && flag === "--base" && commit !== undefined && commit !== ""
    ? commit
    : null;
}
