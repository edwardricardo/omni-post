// @ts-check
/**
 * @file record-coverage-gate.mjs
 * @description Fitness #54, the record-coverage gate: a pull request that deletes or rewrites a
 *   test block lands only with a committed mutation-diff record that measured it. It does not run
 *   a mutation. It reads the base and head `ledger.json`, binds each block id the head lost (a
 *   deletion) and each id whose `bodyHash` changed (a rewrite), and gives each bound block one
 *   class, in this order:
 *
 *   1. moved: a deletion whose base `bodyHash` the head holds under an id the base did not hold,
 *      listed, never refused;
 *   2. live: a block of a ledger row whose collectors name node:test's live tier, which needs a
 *      running API the mutation tool does not start, counted and listed, never refused;
 *   3. no-collector: a block of a ledger row with `collectors: []`, which nothing runs, counted
 *      and listed, never refused;
 *   4. playwright: a deletion, never a rewrite, of a block of a ledger row whose collectors are
 *      Playwright configurations and nothing else, which run it against a built portal the mutation
 *      tool does not start; counted and listed, never refused. A row a second runner also collects
 *      stays out, since the tool measures it through that runner;
 *   5. behaviour change: its test imports directly a changed source (a changed file that is no
 *      ledger row), read at the base for a deletion and at the head for a rewrite, by a relative
 *      specifier (with or without its extension, `.js` written for a `.ts` source, or a directory's
 *      index) or a bare specifier `tsconfig.base.json`'s `compilerOptions.paths` maps or, for a test
 *      under `apps/admin/` or `apps/client/`, that the portal's own alias `@/*` maps, as its
 *      portal's `tsconfig.json` writes it, and no other mapping of a portal config; a target
 *      resolved against its config's `baseUrl` or, with none, its config's directory; each mapping
 *      taken from the side the block is read at, the configs as git holds them at the merge base
 *      for a deletion and as the working tree holds them for a rewrite; listed with
 *      the files, never refused. So is a test that reaches a changed source through one test
 *      helper: it imports directly, by the same rules, a row of shape `helper` of the base ledger
 *      that the change modifies or deletes, and that helper, read on the side the block is read at,
 *      imports a changed source directly by the same rules, through that side's mappings; listed
 *      with the helper and the source.
 *      One hop only: a helper the change adds opens none, a row of any other shape is never a hop,
 *      and a helper's import of another helper is not followed. A string literal that holds the
 *      source's path is not an import, but
 *      a test under `apps/api/tests/unit/scripts/` holding a string literal whose whole value is, or
 *      ends after a `/` with, the path of a changed source under `scripts/testing/` is a behaviour
 *      change too, listed with the files, and so is one whose consecutive string-literal arguments
 *      of a single `path.join(...)` call written in code (never text inside a string), joined with
 *      `/`, are or end after a `/` with that path (a non-literal argument ends a run;
 *      `path.resolve`, concatenation, a template literal, a call inside a template substitution and
 *      a bare `join` import stay unseen);
 *   6. covered: a case of a committed record under
 *      `docs/development/testing-refoundation/mutations/*.record.json` lists the id with
 *      `bodyHash.base` and `bodyHash.head` equal to the two ledgers (`null` at the head for a
 *      deletion), its kind, and SAFE for a deletion or GAIN for a rewrite; a BEHAVIOUR-CHANGED case
 *      (either kind) is counted and listed as a behaviour change instead;
 *   7. self-contained: a deletion, never a rewrite, that no earlier class takes and that no case
 *      of a committed record names (a record that names it decides it: covered, a behaviour change,
 *      or refused by its reason), whose test file, read at the base, reaches nothing outside
 *      itself; counted and listed with the file, never refused. The file's raw text decides,
 *      comments and strings included, so a name or a form written only in a comment or a string
 *      keeps the file out, and whitespace and comments between the tokens of a form are read
 *      through, so neither hides one. The class takes the file only when all of these hold:
 *      - the first list: every module specifier the text names is one of `vitest`, `node:test`,
 *        `node:assert`, `node:assert/strict`, `assert`, `assert/strict`, `events` and
 *        `node:events`, and no mapping of the base that governs the test maps it, since a mapped
 *        name loads a file of the repository;
 *      - every form that names a module is read to its specifier, one quoted literal closed on
 *        its line, and a form the read opens but cannot follow to one keeps the file out. The
 *        forms: a static `import … from` or `export … from`, opened by `import {`, `import *` and
 *        `export *` always and by any other `import` or `export` once its clause reaches `from`
 *        and a quote (so prose such as "import from apps/client" opens none); a bare
 *        `import "…"`; a dynamic `import(…)`; and a member `mock`, `doMock`, `unmock`, `doUnmock`,
 *        `importActual` or `importMock` of `vi`, `vitest` or `jest`, named or under a quoted key,
 *        called at once. A variable, a template, a concatenation or a type argument in place of
 *        the literal, a clause the read cannot follow, such a member not called at once, a
 *        computed key that is no quoted literal, `vi`, `vitest` or `jest` named other than through
 *        a member (a value, a destructuring, an argument) and an import that renames one of them
 *        keep the file out;
 *      - the second list, read as names, not call shapes: the text holds none of the words
 *        `eval`, `Function`, `Reflect`, `globalThis`, `getBuiltinModule`, `XMLHttpRequest`,
 *        `EventSource`, `importScripts`, `require`, `__dirname` and `__filename`, no word that
 *        begins `__vite`, no `import.meta`, no `process` or `fetch` that a `.`, `[`, `(`, `?.` or a
 *        tagged template follows, no `WebSocket` or `Worker` that a `new` reaches, bare,
 *        parenthesised or qualified, and no Unicode escape that spells an ASCII letter, a digit,
 *        `_` or `$`, since one can spell any of these names. `require` being a name of this list,
 *        a `require(…)` keeps the file out whatever it names;
 *   8. refused, named by its reason: `no-record`; `stale-record`, a hash differs, so mutation-diff
 *      is run again; `wrong-kind`; or `failing-verdict: <verdict>`.
 *
 *   RETIRES WHEN, held under `--retire-check`, which `pnpm check:record-coverage` passes, on the
 *   head `ledger.json`: the live class once no row's collectors name
 *   node:test's live tier (`the live class matches no ledger row: delete it (its tier left the
 *   tree)`), the no-collector class once no row has `collectors: []` (`the no-collector class
 *   matches no ledger row: delete it (its files left the quarantine)`), the playwright class once
 *   no row has Playwright configurations alone for collectors (`the playwright class matches no
 *   ledger row: delete it (no test of the ledger runs under Playwright alone)`), the self-contained class
 *   once no test file of a row that holds a block, read in the working tree, reaches nothing
 *   outside itself by the same rule, through the working tree's mappings (`the self-contained
 *   class matches no ledger row: delete it
 *   (every test file of the ledger reaches something outside itself)`); each is exit 1 until the
 *   class is deleted. The self-contained condition counts every row of the head ledger that holds a
 *   block and whose file is such a file, whatever its collectors, live-tier and no-collector rows
 *   included although their own class takes a deletion in them first, so the count is not the set
 *   of files the class would take.
 *
 *   THE BASE is `FITNESS_BASE_REF`, `origin/main` when unset, resolved to its merge base with
 *   `HEAD`. The base ledger is `git show <merge base>:ledger.json`; a test, a helper and a config
 *   read at the base come from git at the merge base by the mode `git ls-tree` gives, a regular
 *   file's text by `git cat-file`. The head is the working tree, which CI checks out at `HEAD`:
 *   its `ledger.json`, its records (the ones git tracks), its configs, its tests and helpers, and
 *   the changed files, `git diff --name-only <merge base>` against it. Every path reaches git as
 *   one argument of an argument list, never through a shell. A test or a helper that git holds at
 *   the base as a link, a directory or a submodule, and a working-tree file whose real path leaves
 *   the root, through `..` or a link, fail the gate closed wherever they are read, with or
 *   without `--retire-check`; so does a config that is a link, on either side.
 *
 *   EXIT CODES: 0 nothing refused; 1 a refused block, a record that is not the tool's shape, or, under
 *   `--retire-check`, a class that matches no row of the head ledger; 2 a
 *   usage error (the command takes no argument but `--summary <file>` and `--retire-check`); 3 the environment, failing
 *   closed: a base that does not resolve or shares no merge base with `HEAD`; `ledger.json`
 *   unreadable, not JSON or with no `files` array on either side; a `tsconfig.base.json` or a
 *   portal's `tsconfig.json` (`apps/admin`, `apps/client`) that is not JSON or is a link, in the
 *   working tree (`<config> is a link`) or at the base (`<config> at the base (<sha>) is not
 *   JSON`, `… is a link`), or whose real path leaves the root in the working tree; a test or a
 *   helper that git holds at the base as other than a regular file (`<file> at the base (<sha>)
 *   is not a regular file`), and the test of a deletion the self-contained class must read that
 *   git holds nothing for there (`… cannot be read`); a test or a helper read in the working
 *   tree whose real path leaves the root (`<file> leaves the root`), and under `--retire-check`
 *   a test file of the head ledger the working tree cannot give; or git failing. A config absent
 *   on its side, or a directory in its place, maps nothing there. No `mutations/` directory with
 *   a refused block is 1, not 3.
 *
 *   RESIDUAL LIMITS, stated rather than implied: (1) it reads the committed ledgers, and that they
 *   match the tree is #52's part; (2) it proves a matching record exists, never that its mutation
 *   was realistic or the record genuine, which the verifier's re-run of mutation-diff proves; (3) a
 *   rename with a body edit reads as a deletion plus an addition, and a deletion whose body the head
 *   holds under a new id, a new copy included, reads as moved; (4) the import
 *   exclusion reads direct imports and one hop through a changed helper row only, and the script
 *   suites' rule a whole literal only, so a test that reaches a changed source through any other
 *   module (one the change does not touch, a helper the change adds, a changed row of a shape other
 *   than `helper`, or a second helper), a path built from fragments, a literal
 *   outside `apps/api/tests/unit/scripts/` or a changed file outside `scripts/testing/` needs the tool's measured BEHAVIOUR-CHANGED verdict in a committed record;
 *   the mappings it reads are every one of `tsconfig.base.json` and, of each portal's own config,
 *   `@/*` alone, read on the side the block is read at, as JSON, with no `extends` followed, so a
 *   pull request that edits one of these configs changes what the gate maps for its rewrites and
 *   never for its deletions, and a specifier that only another mapping of a portal config (the
 *   client's `@packages/ui` and `@providers/instagram/*`) or another workspace's own
 *   `tsconfig.json` (each provider package declares one) maps imports nothing the gate sees, and
 *   that test needs the same record; and the import read matches the raw text of the test and of
 *   the helper, so an import written only inside a comment, and a `typeof import("…")` in a type
 *   position, read as imports, and a block whose test loads no changed source can be listed
 *   through one;
 *   (5) a file the ledger excludes is invisible; (6) a block's
 *   `bodyHash` covers its callback body only, so a row deleted from an `it.each` table, or an
 *   expected value weakened in one, changes no id and no hash and binds nothing (plan row
 *   RECORD-COVERAGE-EACH-TABLES); (7) a live-tier, no-collector, playwright or self-contained block
 *   is listed, never measured, so whether a deleted one took the only check of a behaviour is read
 *   by the reviewer from the list, and the self-contained class reads names and forms, not what a test does: a
 *   test stays in it that reaches a file or a process through one of four families the rule does
 *   not name: a constructor reached through `.constructor` (an async function's), a global
 *   reached under a computed or an aliased name the second list does not hold (`const p =
 *   process`, `self["fetch"]`), node:test's `run()`, which runs other test files, and a matcher
 *   that reads a file by its path (vitest's `toMatchFileSnapshot`, node:test's file snapshots);
 *   (8) the tool decides a case only
 *   when every other test of its scope is green at the base, so when a pull request's own change
 *   of contract fails another block of the scope at the merge base, the record is measured with
 *   `--base` against a commit of the pull request in which the listed block alone keeps its
 *   earlier body; a record cites its base and this gate does not check that the base exists, so
 *   that commit stays in the pull request's history.
 *
 *   Usage: `node scripts/testing/record-coverage-gate.mjs [--summary <file>] [--retire-check]`, or
 *   `pnpm check:record-coverage`. `--summary` appends the lines as a Markdown table, which is how
 *   the workflow step writes its job summary.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  boundBlocks,
  changedHelperImports,
  changedImports,
  changedLiterals,
  classify,
  countsOf,
  isSelfContained,
  ledgerIndexOf,
  listedOf,
  parseRecord,
  pathAliasesOf,
  retiredClassesOf,
} from "./lib/record-coverage-core.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const DEFAULT_BASE_REF = "origin/main";
const LEDGER = "ledger.json";
const RECORDS = "docs/development/testing-refoundation/mutations";
const RECORD_SUFFIX = ".record.json";
const TSCONFIG = "tsconfig.base.json";
/**
 * The portals' own configs, each the nearest `tsconfig.json` above every test of its portal: each
 * maps `@/*` into its portal's directory, which `tsconfig.base.json` does not map.
 */
const PORTAL_TSCONFIGS = Object.freeze(["apps/admin/tsconfig.json", "apps/client/tsconfig.json"]);
/**
 * The one mapping the gate takes from a portal's config: the alias the portal defines for itself.
 * The portal's mappings of shared packages are not read, so a block of a portal test that reaches
 * a changed package only through one of them needs a record.
 */
const PORTAL_ALIAS = "@/*";
const PREFIX = "record-coverage-gate: ";
const USAGE =
  "usage: node scripts/testing/record-coverage-gate.mjs [--summary <file>] [--retire-check]";
const EXIT = Object.freeze({ CLEAN: 0, VERDICT: 1, USAGE: 2, UNREAD: 3 });

/**
 * @typedef {{ value: string } | { error: string, closed?: boolean }} Read `closed` marks an error
 *   that fails the gate closed wherever the file is read: a path whose real path leaves the root,
 *   or a file git holds as other than a regular file.
 * @typedef {{ exitCode: number, lines: string[] }} Outcome
 * @typedef {Outcome & { markdown: string | null }} Evaluation
 * @typedef {import("./lib/record-coverage-core.mjs").Alias} Alias
 * @typedef {import("./lib/record-coverage-core.mjs").Hop} Hop
 * @typedef {import("./lib/record-coverage-core.mjs").LedgerIndex} LedgerIndex
 * @typedef {import("./lib/record-coverage-core.mjs").CommittedRecord} CommittedRecord
 * @typedef {import("./lib/record-coverage-core.mjs").Bound} Bound
 */

/**
 * @description The message of a thrown value.
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
}

/** How much of what git printed on stderr a failure's reason carries. */
const GIT_REASON_LIMIT = 400;

/**
 * @description Why a git call failed: what git printed on stderr, its lines joined, cut at
 *   `GIT_REASON_LIMIT` characters, since the line that names the cause can follow a warning; else
 *   the message of the thrown value, which names the command alone.
 * @param {unknown} error
 * @returns {string}
 */
function gitReasonOf(error) {
  const printed =
    error instanceof Error && "stderr" in error && typeof error.stderr === "string"
      ? error.stderr
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "")
          .join("; ")
          .slice(0, GIT_REASON_LIMIT)
      : "";
  return printed === "" ? messageOf(error) : printed;
}

/**
 * @description Runs git in a root and returns its stdout, or the error it failed with.
 * @param {string} root
 * @returns {(args: readonly string[]) => Read}
 */
function gitIn(root) {
  return (args) => {
    try {
      const value = execFileSync("git", args, {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 512 * 1024 * 1024,
      });
      return { value };
    } catch (error) {
      return { error: gitReasonOf(error) };
    }
  };
}

/**
 * @description Reads a working-tree file, or the error it failed with. A path from a ledger can
 *   name any place, so a file whose real path leaves the root, through `..` or a link, is not read,
 *   and that error fails the gate closed wherever the file is read.
 * @param {string} root
 * @param {string} file Repository-relative.
 * @returns {Read}
 */
function readTree(root, file) {
  try {
    const top = realpathSync(root);
    const real = realpathSync(path.join(root, file));
    if (!real.startsWith(`${top}${path.sep}`)) {
      return { error: `${file} leaves the root: failing closed`, closed: true };
    }
    return { value: readFileSync(real, "utf8") };
  } catch (error) {
    return { error: messageOf(error) };
  }
}

/**
 * @description Says whether a path of the working tree is a symbolic link itself.
 * @param {string} full
 * @returns {boolean} `false` for a path that does not exist.
 */
function isLink(full) {
  try {
    return lstatSync(full).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * @description What git holds at a path at the merge base, by the mode `git ls-tree` gives: a
 *   regular file with its text, a link, a directory (a tree or a submodule), or nothing; or the
 *   error git failed with. `git show` would print a link's target or a tree's listing as text.
 * @param {(args: readonly string[]) => Read} git
 * @param {string} sha The merge base.
 * @returns {(file: string) => { kind: "file", value: string } | { kind: "link" | "directory" | "absent" } | { error: string }}
 */
function baseEntryIn(git, sha) {
  return (file) => {
    const listed = git(["ls-tree", "-z", sha, "--", file]);
    if ("error" in listed) return listed;
    const entry = pathsOf(listed.value).find((line) => line.endsWith(`\t${file}`));
    if (entry === undefined) return { kind: "absent" };
    const [, mode, object] = /^(\d+) \w+ ([0-9a-f]+)\t/.exec(entry) ?? [];
    if (mode === "120000") return { kind: "link" };
    if (mode !== "100644" && mode !== "100755") return { kind: "directory" };
    const blob = git(["cat-file", "blob", object ?? ""]);
    return "error" in blob ? blob : { kind: "file", value: blob.value };
  };
}

/**
 * @description Reads a config in the working tree: its text; `null` when it is absent or a
 *   directory, which maps nothing; an error that fails the gate closed when it is a link or its
 *   real path leaves the root.
 * @param {string} root
 * @returns {(file: string) => { value: string | null } | { error: string }}
 */
function treeConfigIn(root) {
  return (file) => {
    if (isLink(path.join(root, file))) return { error: `${file} is a link: failing closed` };
    const read = readTree(root, file);
    if (!("error" in read)) return read;
    return read.closed === true ? { error: read.error } : { value: null };
  };
}

/**
 * @description Reads a config at the merge base: its text; `null` when git holds nothing at its
 *   path or a directory, which maps nothing; an error that fails the gate closed when git holds a
 *   link there or fails.
 * @param {(file: string) => ReturnType<ReturnType<typeof baseEntryIn>>} entryOf
 * @param {string} sha The merge base.
 * @returns {(file: string) => { value: string | null } | { error: string }}
 */
function baseConfigIn(entryOf, sha) {
  return (file) => {
    const entry = entryOf(file);
    if ("error" in entry) {
      return {
        error: `${file} at the base (${sha}) cannot be read (${entry.error}): failing closed`,
      };
    }
    if (entry.kind === "link")
      return { error: `${file} at the base (${sha}) is a link: failing closed` };
    return entry.kind === "file" ? { value: entry.value } : { value: null };
  };
}

/**
 * @description Reads a test or a helper at the merge base: its text when git holds a regular file
 *   there; an error when git holds nothing there; an error that fails the gate closed wherever the
 *   file is read when git holds a link, a directory or a submodule there, or fails.
 * @param {(file: string) => ReturnType<ReturnType<typeof baseEntryIn>>} entryOf
 * @param {string} sha The merge base.
 * @returns {(file: string) => Read}
 */
function baseFileIn(entryOf, sha) {
  return (file) => {
    const entry = entryOf(file);
    const where = `${file} at the base (${sha})`;
    if ("error" in entry) {
      return { error: `${where} cannot be read (${entry.error}): failing closed`, closed: true };
    }
    if (entry.kind === "absent") return { error: `${where} cannot be read: failing closed` };
    if (entry.kind !== "file") {
      return { error: `${where} is not a regular file: failing closed`, closed: true };
    }
    return { value: entry.value };
  };
}

/**
 * @description The path mappings of one side: every mapping of `tsconfig.base.json` and the `@/*`
 *   of each portal's config, each config parsed as JSON with no `extends` followed.
 * @param {(file: string) => { value: string | null } | { error: string }} readConfig A config's
 *   text on that side, `null` when it maps nothing there, or the error that fails the gate closed.
 * @param {string} where How a message names the side after the config, `""` for the working tree.
 * @returns {{ value: Alias[] } | { error: string }}
 */
function aliasesOn(readConfig, where) {
  /** @type {Alias[]} */
  const aliases = [];
  for (const file of [TSCONFIG, ...PORTAL_TSCONFIGS]) {
    const config = readConfig(file);
    if ("error" in config) return config;
    if (config.value === null) continue;
    /** @type {unknown} */
    let parsed;
    try {
      parsed = JSON.parse(config.value);
    } catch {
      return { error: `${file}${where} is not JSON: failing closed` };
    }
    const dir = path.posix.dirname(file);
    const mapped = pathAliasesOf(parsed, dir === "." ? "" : dir);
    aliases.push(
      ...(file === TSCONFIG ? mapped : mapped.filter((alias) => alias.pattern === PORTAL_ALIAS))
    );
  }
  return { value: aliases };
}

/**
 * @description Parses and indexes one side's `ledger.json`.
 * @param {Read} read
 * @param {string} side How the error names the side.
 * @returns {{ value: LedgerIndex } | { error: string }}
 */
function ledgerOf(read, side) {
  if ("error" in read) return { error: `${LEDGER} at ${side} cannot be read: failing closed` };
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(read.value);
  } catch {
    return { error: `${LEDGER} at ${side} is not JSON: failing closed` };
  }
  const index = ledgerIndexOf(parsed);
  return "error" in index
    ? { error: `${LEDGER} at ${side} ${index.error}: failing closed` }
    : index;
}

/**
 * @description Splits git's NUL-separated output into its paths.
 * @param {string} output
 * @returns {string[]}
 */
function pathsOf(output) {
  return output.split("\u0000").filter((entry) => entry !== "");
}

/**
 * @description Escapes a Markdown table cell.
 * @param {string} text
 * @returns {string}
 */
function cell(text) {
  return text.replaceAll("|", "\\|");
}

/**
 * @description Runs the rule over a root and a base, and renders the job summary beside the lines.
 * @param {{ root: string, baseRef: string, retireCheck: boolean }} input `retireCheck` adds the
 *   check that each counted class still matches a row of the head ledger.
 * @returns {Evaluation}
 */
function evaluate({ root, baseRef, retireCheck }) {
  const git = gitIn(root);
  /** @type {(message: string) => Evaluation} */
  const unread = (message) => ({
    exitCode: EXIT.UNREAD,
    lines: [`${PREFIX}${message}`],
    markdown: null,
  });
  const resolved = git(["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`]);
  if ("error" in resolved || resolved.value.trim() === "") {
    return unread(`the base ${baseRef} does not resolve to a commit: failing closed`);
  }
  const merged = git(["merge-base", resolved.value.trim(), "HEAD"]);
  if ("error" in merged || merged.value.trim() === "") {
    return unread(`the base ${baseRef} shares no merge base with HEAD: failing closed`);
  }
  const sha = merged.value.trim();
  const base = ledgerOf(git(["show", `${sha}:${LEDGER}`]), `the base (${sha})`);
  if ("error" in base) return unread(base.error);
  const head = ledgerOf(readTree(root, LEDGER), "the head (the working tree)");
  if ("error" in head) return unread(head.error);
  const changed = git(["diff", "--name-only", "-z", sha, "--"]);
  const tracked = git(["ls-files", "-z", "--", RECORDS]);
  if ("error" in changed) return unread(`git diff against ${sha} failed: ${changed.error}`);
  if ("error" in tracked) return unread(`git ls-files ${RECORDS} failed: ${tracked.error}`);
  const treeAliases = aliasesOn(treeConfigIn(root), "");
  if ("error" in treeAliases) return unread(treeAliases.error);
  const baseEntry = baseEntryIn(git, sha);
  const baseAliases = aliasesOn(baseConfigIn(baseEntry, sha), ` at the base (${sha})`);
  if ("error" in baseAliases) return unread(baseAliases.error);
  /** A block read at the base resolves through the base's mappings, one read at the head the tree's. */
  const aliasesAt = { base: baseAliases.value, head: treeAliases.value };
  const rows = new Set([...base.value.paths, ...head.value.paths]);
  const changedFiles = pathsOf(changed.value);
  const sources = changedFiles.filter((file) => !rows.has(file));

  /** @type {string[]} */
  const problems = [];
  if (retireCheck) {
    let selfContainedTests = 0;
    for (const file of [...head.value.tests].sort()) {
      const text = readTree(root, file);
      if ("error" in text) {
        // The read's own reason, whichever it is, without the ending this message gives it.
        const reason = text.error.replace(/: failing closed$/, "");
        return unread(
          `${file}, a test file of the head ${LEDGER}, cannot be read (${reason}): failing closed`
        );
      }
      if (isSelfContained(file, text.value, treeAliases.value)) selfContainedTests += 1;
    }
    problems.push(...retiredClassesOf(head.value, selfContainedTests));
  }
  /** @type {CommittedRecord[]} */
  const records = [];
  const recordFiles = pathsOf(tracked.value).filter(
    (file) => path.posix.dirname(file) === RECORDS && file.endsWith(RECORD_SUFFIX)
  );
  for (const file of recordFiles.sort()) {
    const text = readTree(root, file);
    const parsed = "error" in text ? { error: "it cannot be read" } : parseRecord(text.value);
    if ("error" in parsed) problems.push(`${file} is not a mutation-diff record: ${parsed.error}`);
    else records.push({ file, cases: parsed.value });
  }

  const bound = boundBlocks(base.value, head.value);
  const baseFile = baseFileIn(baseEntry, sha);
  /** @type {Map<string, Read>} */
  const reads = new Map();
  /** @type {(side: "base" | "head", file: string) => Read} */
  const readAt = (side, file) => {
    const key = `${side}\u0000${file}`;
    const held = reads.get(key);
    if (held !== undefined) return held;
    const read = side === "base" ? baseFile(file) : readTree(root, file);
    reads.set(key, read);
    return read;
  };
  /** The first error of the import reads that fails the gate closed. @type {string | null} */
  let failure = null;
  /**
   * A file's text on a side for the import reads, `""` when it cannot be read: a text that names
   * nothing excludes nothing, so the block falls through to its records. An error that fails the
   * gate closed is kept in `failure`.
   * @type {(side: "base" | "head", file: string) => string}
   */
  const textAt = (side, file) => {
    const read = readAt(side, file);
    if (!("error" in read)) return read.value;
    if (read.closed === true) failure ??= read.error;
    return "";
  };
  /** @type {Map<"base" | "head", Map<string, string>>} */
  const helperTexts = new Map();
  /**
   * The rows of shape `helper` of the base ledger that the change modifies or deletes, each with
   * its text on a side. A helper the change adds is no row of the base ledger, so it opens no hop.
   * Every path comes from git's list of changed files.
   * @type {(side: "base" | "head") => Map<string, string>}
   */
  const changedHelpersAt = (side) => {
    const held = helperTexts.get(side);
    if (held !== undefined) return held;
    const texts = new Map(
      changedFiles
        .filter((file) => base.value.helpers.has(file))
        .map((file) => [file, textAt(side, file)])
    );
    helperTexts.set(side, texts);
    return texts;
  };
  /** @type {Map<string, string[]>} */
  const imports = new Map();
  /** @type {Map<string, Hop[]>} */
  const hops = new Map();
  /** @type {Map<string, string[]>} */
  const literals = new Map();
  for (const block of bound) {
    if (block.movedTo !== null) continue;
    /** @type {"base" | "head"} */
    const side = block.kind === "deletion" ? "base" : "head";
    const file = side === "base" ? block.path : block.headPath;
    const text = textAt(side, file);
    imports.set(block.id, changedImports(file, text, sources, aliasesAt[side]));
    hops.set(
      block.id,
      changedHelperImports(file, text, changedHelpersAt(side), sources, aliasesAt[side])
    );
    literals.set(block.id, changedLiterals(file, text, sources));
  }
  if (failure !== null) return unread(failure);
  /**
   * What the text of a deleted block's test says, read at the base. An empty text would read as
   * reaching nothing, so a test git cannot give there is kept in `failure` and fails the gate
   * closed instead.
   * @type {(block: Bound) => boolean}
   */
  const selfContainedAt = (block) => {
    const text = readAt("base", block.path);
    if ("error" in text) {
      failure ??= text.error;
      return false;
    }
    return isSelfContained(block.path, text.value, aliasesAt.base);
  };
  const entries = classify(bound, { imports, hops, literals, records }, selfContainedAt);
  // A read that failed above left an entry that is no verdict: nothing reads `entries` before this.
  if (failure !== null) return unread(failure);
  const counts = countsOf(entries);
  const summary =
    `${bound.length} bound blocks against ${baseRef} (${sha}): ${counts.covered} covered, ` +
    `${counts.moved} moved, ${counts.live} live, ${counts.noCollector} no-collector, ` +
    `${counts.playwright} playwright, ${counts.behaviour} behaviour change, ` +
    `${counts.selfContained} self-contained, ${counts.refused} refused`;
  const listed = listedOf(entries);
  const lines = [
    summary,
    ...listed.map((entry) => `${entry.cls}: ${entry.id} (${entry.kind}): ${entry.detail}`),
    ...problems,
  ].map((text) => `${PREFIX}${text}`);
  const table =
    listed.length === 0
      ? []
      : [
          "| Class | Block | Kind | Detail |",
          "| --- | --- | --- | --- |",
          ...listed.map(
            (entry) =>
              `| ${entry.cls} | \`${cell(entry.id)}\` | ${entry.kind} | ${cell(entry.detail)} |`
          ),
          "",
        ];
  const markdown = [
    "### Fitness #54: record coverage",
    "",
    summary,
    "",
    ...table,
    ...problems.map((problem) => `- ${cell(problem)}`),
  ].join("\n");
  return {
    exitCode: counts.refused > 0 || problems.length > 0 ? EXIT.VERDICT : EXIT.CLEAN,
    lines,
    markdown: problems.length > 0 ? `${markdown}\n` : markdown,
  };
}

/**
 * @description Runs the gate over a repository root against a base ref. Everything it reads lives
 *   under `root` and in its git history, so the suite drives the rule on scratch repositories.
 * @param {{ root?: string, baseRef?: string, retireCheck?: boolean }} [input]
 * @returns {Outcome} The exit code and the lines to print.
 */
export function runGate({ root = ROOT, baseRef = DEFAULT_BASE_REF, retireCheck = false } = {}) {
  const { exitCode, lines } = evaluate({ root, baseRef, retireCheck });
  return { exitCode, lines };
}

/**
 * @description The command: reads `--summary <file>`, `--retire-check` and the base from `FITNESS_BASE_REF`, runs
 *   the gate, appends the job summary and returns what to print; the entry point prints it.
 * @param {readonly string[]} argv The arguments after the script.
 * @param {{ root?: string, env?: Readonly<Record<string, string | undefined>> }} [seams] The root
 *   and the environment, replaced by the suite.
 * @returns {{ code: number, stdout: string, stderr: string }}
 */
export function main(argv, seams = {}) {
  const rest = argv.filter((arg) => arg !== "--retire-check");
  const retireCheck = rest.length < argv.length;
  const summaryFile = rest.length === 2 && rest[0] === "--summary" ? (rest[1] ?? "") : null;
  if (
    (rest.length > 0 && summaryFile === null) ||
    summaryFile === "" ||
    argv.length - rest.length > 1
  ) {
    return { code: EXIT.USAGE, stdout: "", stderr: `${USAGE}\n` };
  }
  const env = seams.env ?? process.env;
  const baseRef = env["FITNESS_BASE_REF"] || DEFAULT_BASE_REF;
  /** @type {Evaluation} */
  let result;
  try {
    result = evaluate({ root: seams.root ?? ROOT, baseRef, retireCheck });
  } catch (error) {
    result = {
      exitCode: EXIT.UNREAD,
      lines: [`${PREFIX}the gate failed: ${messageOf(error)}`],
      markdown: null,
    };
  }
  const text = result.lines.map((entry) => `${entry}\n`).join("");
  if (summaryFile !== null && result.markdown !== null) {
    try {
      appendFileSync(summaryFile, result.markdown);
    } catch (error) {
      return {
        code: EXIT.UNREAD,
        stdout: "",
        stderr: `${text}${PREFIX}the summary could not be written to ${summaryFile}: ${messageOf(error)}\n`,
      };
    }
  }
  return result.exitCode === EXIT.UNREAD
    ? { code: result.exitCode, stdout: "", stderr: text }
    : { code: result.exitCode, stdout: text, stderr: "" };
}

/**
 * True only when this file is the process entry point, so importing it for the suite does not run
 * the command.
 *
 * @returns {boolean}
 */
function invokedAsScript() {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedAsScript()) {
  const run = main(process.argv.slice(2));
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  process.exitCode = run.code;
}
