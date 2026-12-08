// @ts-check
/**
 * @file git-environment.mjs
 * @description The environment a gate runs `git` in. A git hook exports variables such as
 *   `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` to everything it starts, and a shell may export
 *   any of the variables git reads as local to one repository; each points git at a repository, a
 *   common directory, a work tree, an index, an object store or a configuration other than the one
 *   the gate's root holds, so a gate run under one would list, diff, show and write beside another
 *   tree and judge it as the root's. The gates that read git drop every one of them, so git finds
 *   the repository from the root it runs in. Configuration handed to git through the environment,
 *   by `git -c` (`GIT_CONFIG_PARAMETERS`) or by `GIT_CONFIG_COUNT` with its numbered keys and
 *   values, therefore never reaches a gate's git, since a `core.worktree` passed that way would
 *   point it at another tree: a caller that needs a setting there writes it to a configuration file
 *   git reads, such as the repository's own or the one `GIT_CONFIG_GLOBAL` names. It imports
 *   nothing, so a gate that must load no package can use it.
 * @layer infrastructure
 */

/**
 * The variables git reads as local to one repository, exactly the list
 * `git rev-parse --local-env-vars` prints ("List the GIT_* environment variables that are local to
 * the repository (e.g. GIT_DIR or GIT_WORK_TREE, but not GIT_EDITOR)",
 * https://git-scm.com/docs/git-rev-parse#Documentation/git-rev-parse.txt---local-env-vars). A git
 * that lists another one turns the module's suite red until it is added here.
 */
const FOREIGN_GIT_VARIABLES = Object.freeze([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_INTERNAL_SUPER_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
]);

/**
 * @description The environment for a `git` call, without the variables that would point it at
 *   another repository.
 * @param {NodeJS.ProcessEnv} [environment] The environment to start from; the process's own by
 *   default.
 * @returns {NodeJS.ProcessEnv} A copy of it without any variable of `FOREIGN_GIT_VARIABLES`.
 */
export function gitEnvironment(environment = process.env) {
  return Object.fromEntries(
    Object.entries(environment).filter(([key]) => !FOREIGN_GIT_VARIABLES.includes(key))
  );
}
