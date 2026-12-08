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
 *   4. behaviour change: its test imports directly a changed source (a changed file that is no
 *      ledger row), read at the base for a deletion and at the head for a rewrite, by a relative
 *      specifier (with or without its extension, `.js` written for a `.ts` source, or a directory's
 *      index) or a bare specifier `tsconfig.base.json`'s `compilerOptions.paths` maps or, for a test
 *      under `apps/admin/` or `apps/client/`, that the portal's own alias `@/*` maps, as its
 *      portal's `tsconfig.json` writes it, and no other mapping of a portal config; a target
 *      resolved against its config's `baseUrl` or, with none, its config's directory; each mapping
 *      taken from the side the block is read at, the configs as `git show <merge base>:<config>`
 *      gives them for a deletion and as the working tree holds them for a rewrite; listed with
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
 *   5. covered: a case of a committed record under
 *      `docs/development/testing-refoundation/mutations/*.record.json` lists the id with
 *      `bodyHash.base` and `bodyHash.head` equal to the two ledgers (`null` at the head for a
 *      deletion), its kind, and SAFE for a deletion or GAIN for a rewrite; a BEHAVIOUR-CHANGED case
 *      (either kind) is counted and listed as a behaviour change instead;
 *   6. self-contained: a deletion, never a rewrite, that no earlier class takes and that no case
 *      of a committed record names (a record that names it decides it: covered, a behaviour change,
 *      or refused by its reason), whose test file, read at the base, reaches nothing outside
 *      itself; counted and listed with the file, never refused. The file's raw text, comments and
 *      strings included,
 *      decides, and the class takes it only when both hold: every module specifier the text names
 *      is one of `vitest`, `node:test`, `node:assert`, `node:assert/strict`, `assert`,
 *      `assert/strict`, `events` and `node:events`; and the text names none of `import.meta`,
 *      `process.`, `__dirname`, `__filename`, `fetch(`, `new WebSocket(`, `new Worker(`, `eval(`
 *      and `new Function(`. A specifier is what a static `import … from`, an `export … from`, a
 *      bare `import "…"`, a dynamic `import(…)`, a `require(…)` or a call of `mock`, `doMock`,
 *      `unmock`, `doUnmock`, `importActual` or `importMock`, on `vi` or any other receiver, names;
 *      one that is not a single string literal (a variable, a template, a concatenation, a literal
 *      holding an escape, a type argument) keeps the file out. Whitespace and comments between
 *      the tokens of a form are read through, `?.` reads as `.`, and `?.(` or a tagged template
 *      opens a call, so neither a comment nor a spacing hides a specifier or a way out, and a name
 *      written only in a comment or a string keeps the file out too;
 *   7. refused, named by its reason: `no-record`; `stale-record`, a hash differs, so mutation-diff
 *      is run again; `wrong-kind`; or `failing-verdict: <verdict>`.
 *
 *   RETIRES WHEN, held under `--retire-check`, which `pnpm check:record-coverage` passes, on the
 *   head `ledger.json`: the live class once no row's collectors name
 *   node:test's live tier (`the live class matches no ledger row: delete it (its tier left the
 *   tree)`), the no-collector class once no row has `collectors: []` (`the no-collector class
 *   matches no ledger row: delete it (its files left the quarantine)`), the self-contained class
 *   once no test file of a row that holds a block, read in the working tree, reaches nothing
 *   outside itself by the same rule (`the self-contained class matches no ledger row: delete it
 *   (every test file of the ledger reaches something outside itself)`); each is exit 1 until the
 *   class is deleted. The self-contained condition counts every row of the head ledger that holds a
 *   block and whose file is such a file, whatever its collectors, live-tier and no-collector rows
 *   included although their own class takes a deletion in them first, so the count is not the set
 *   of files the class would take.
 *
 *   THE BASE is `FITNESS_BASE_REF`, `origin/main` when unset, resolved to its merge base with
 *   `HEAD`. The base ledger, a test or a helper read at the base and the base's configs come from
 *   git at the merge base (`git show`, and `git ls-tree` with `git cat-file` for a config); the
 *   head is the working tree, which CI checks out at `HEAD`: its `ledger.json`, its records (the
 *   ones git tracks), its configs, its tests and the changed files, `git diff --name-only <merge
 *   base>` against it. A working-tree file is read only inside the root: one whose real path
 *   leaves it, through `..` or a link, is not read. Every path reaches git as one argument of an
 *   argument list, never through a shell.
 *
 *   EXIT CODES: 0 nothing refused; 1 a refused block, a record that is not the tool's shape, or, under
 *   `--retire-check`, a class that matches no row of the head ledger; 2 a
 *   usage error (the command takes no argument but `--summary <file>` and `--retire-check`); 3 the environment, failing
 *   closed: a base that does not resolve or shares no merge base with `HEAD`, `ledger.json`
 *   unreadable, not JSON or with no `files` array on either side, a `tsconfig.base.json` or a
 *   portal's `tsconfig.json` (`apps/admin`, `apps/client`) that is not JSON in the working tree
 *   or at the base (`<config> at the base (<sha>) is not JSON`), the test of a deletion the
 *   self-contained class must read that git cannot show at the base, under `--retire-check` a
 *   test file of the head ledger the working tree cannot give, or git failing. A config the
 *   working tree cannot give maps nothing there, an absent one and a directory in its place alike,
 *   and a config absent at the base, or a directory in its place, maps nothing there. No
 *   `mutations/` directory with a refused block is 1, not 3.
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
 *   RECORD-COVERAGE-EACH-TABLES); (7) a live-tier, no-collector or self-contained block is listed,
 *   never measured, and the self-contained class reads names, not what a test does: a test that
 *   reaches a file or a process through anything neither list names stays in it, such as a global
 *   reached under another name or through a computed member (`const p = process`,
 *   `globalThis["process"]`, `vi["importActual"]`), a loader taken as a value and called under
 *   another name (`const load = vi.importActual`), an identifier written with a Unicode escape,
 *   node:test's `run()`, which runs other test files, and a matcher that reads a file by its path
 *   (vitest's `toMatchFileSnapshot`, node:test's file snapshots); (8) the tool decides a case only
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
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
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
  unclaimedDeletions,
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
 * @typedef {{ value: string } | { error: string }} Read
 * @typedef {{ exitCode: number, lines: string[] }} Outcome
 * @typedef {Outcome & { markdown: string | null }} Evaluation
 * @typedef {import("./lib/record-coverage-core.mjs").Alias} Alias
 * @typedef {import("./lib/record-coverage-core.mjs").Hop} Hop
 * @typedef {import("./lib/record-coverage-core.mjs").LedgerIndex} LedgerIndex
 * @typedef {import("./lib/record-coverage-core.mjs").CommittedRecord} CommittedRecord
 */

/**
 * @description The message of a thrown value.
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error);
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
      return { error: messageOf(error) };
    }
  };
}

/**
 * @description Reads a working-tree file, or the error it failed with. A path from a ledger can
 *   name any place, so a file whose real path leaves the root, through `..` or a link, is not read.
 * @param {string} root
 * @param {string} file Repository-relative.
 * @returns {Read}
 */
function readTree(root, file) {
  try {
    const top = realpathSync(root);
    const real = realpathSync(path.join(root, file));
    if (!real.startsWith(`${top}${path.sep}`)) return { error: `${file} leaves the root` };
    return { value: readFileSync(real, "utf8") };
  } catch (error) {
    return { error: messageOf(error) };
  }
}

/**
 * @description Reads a config at the merge base: its text when git holds a file at its path,
 *   `null` when git holds nothing there or a directory in its place, which maps nothing, or the
 *   error git failed with.
 * @param {(args: readonly string[]) => Read} git
 * @param {string} sha The merge base.
 * @returns {(file: string) => { value: string | null } | { error: string }}
 */
function baseConfigIn(git, sha) {
  return (file) => {
    const listed = git(["ls-tree", "-z", sha, "--", file]);
    if ("error" in listed) return { error: `git ls-tree ${sha} ${file} failed: ${listed.error}` };
    const entry = pathsOf(listed.value).find((line) => line.endsWith(`\t${file}`)) ?? "";
    const [, type, object] = /^\d+ (\w+) ([0-9a-f]+)\t/.exec(entry) ?? [];
    if (type !== "blob" || object === undefined) return { value: null };
    const blob = git(["cat-file", "blob", object]);
    return "error" in blob ? { error: `git cat-file blob ${object} failed: ${blob.error}` } : blob;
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
  const treeAliases = aliasesOn((file) => {
    const config = readTree(root, file);
    return "error" in config ? { value: null } : config;
  }, "");
  if ("error" in treeAliases) return unread(treeAliases.error);
  const baseAliases = aliasesOn(baseConfigIn(git, sha), ` at the base (${sha})`);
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
        return unread(`${file}, a test file of the head ${LEDGER}, cannot be read: failing closed`);
      }
      if (isSelfContained(text.value)) selfContainedTests += 1;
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
  /** @type {Map<string, Read>} */
  const reads = new Map();
  /** @type {(side: "base" | "head", file: string) => Read} */
  const readAt = (side, file) => {
    const key = `${side}\u0000${file}`;
    const held = reads.get(key);
    if (held !== undefined) return held;
    const read = side === "base" ? git(["show", `${sha}:${file}`]) : readTree(root, file);
    reads.set(key, read);
    return read;
  };
  /**
   * A file's text on a side for the import reads, `""` when it cannot be read: a text that names
   * nothing excludes nothing, so the block falls through to its records.
   * @type {(side: "base" | "head", file: string) => string}
   */
  const textAt = (side, file) => {
    const read = readAt(side, file);
    return "error" in read ? "" : read.value;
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
  if (sources.length > 0) {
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
  }
  /**
   * The deletions only their test's text decides, each read at the base. An empty text would read
   * as reaching nothing, so a test git cannot show there fails the gate closed instead.
   * @type {Set<string>}
   */
  const selfContained = new Set();
  for (const block of unclaimedDeletions(bound, { imports, hops, literals, records })) {
    const text = readAt("base", block.path);
    if ("error" in text) {
      return unread(`${block.path} at the base (${sha}) cannot be read: failing closed`);
    }
    if (isSelfContained(text.value)) selfContained.add(block.id);
  }
  const entries = classify(bound, { imports, hops, literals, records, selfContained });
  const counts = countsOf(entries);
  const summary =
    `${bound.length} bound blocks against ${baseRef} (${sha}): ${counts.covered} covered, ` +
    `${counts.moved} moved, ${counts.live} live, ${counts.noCollector} no-collector, ` +
    `${counts.behaviour} behaviour change, ${counts.selfContained} self-contained, ` +
    `${counts.refused} refused`;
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
