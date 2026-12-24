// @ts-check
/**
 * @file record-coverage-core.mjs
 * @description The pure core of the record-coverage gate, fitness #54, and the direct-import read
 *   it shares with the differential mutation tool's scope: which test blocks a pull request binds
 *   (a ledger id the head lost, or one whose `bodyHash` changed), the class each one falls in, the
 *   shape of a mutation-diff record, and the files a module names directly. It reads no file and
 *   spawns nothing, and it imports Node's own modules only, so the gate runs in a job that installs
 *   nothing; `scripts/testing/record-coverage-gate.mjs` reads git and the tree and hands it here.
 *
 *   THE CLASSES, in order: moved (a deleted block whose base `bodyHash` the head holds under
 *   an id the base did not hold), live (a block of a row node:test's live tier runs, which needs a
 *   running API the mutation tool does not start), no-collector (a block of a row with
 *   `collectors: []`, which nothing runs), playwright (a deletion, never a rewrite, of a block of a
 *   row Playwright alone runs, against a built portal the mutation tool does not start),
 *   behaviour change (its test imports a changed source directly, by a relative
 *   specifier or a bare one the root's mappings or its own portal's alias `@/*` map, or through one
 *   changed row of shape `helper` of the base ledger that itself imports a changed source directly, a test under
 *   `apps/api/tests/unit/scripts/` names a changed `scripts/testing/` file in a string literal or a `path.join` run of literals, or its record says BEHAVIOUR-CHANGED),
 *   covered (a record case lists it with both hashes equal to the ledgers and SAFE for a deletion
 *   or GAIN for a rewrite), self-contained (a deletion no earlier class takes and no record names,
 *   whose test, read at the base, reaches nothing outside itself as `isSelfContained` reads it),
 *   and refused, named by its reason: `no-record`, `stale-record`, `wrong-kind` or
 *   `failing-verdict: <verdict>`. The four counted classes retire themselves:
 *   `retiredClassesOf` names each one no row of the head ledger matches any more.
 * @layer infrastructure
 */
import path from "node:path";

/**
 * A module specifier of an `import … from`, an `export … from`, a bare `import "…"` or an
 * `import("…")`: the cheap static read both callers make.
 */
const SPECIFIER =
  /\b(?:import|export)\b[^'"`;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

/** Where the script suites live: they load the scripts they test by a path written as a literal. */
const SCRIPT_SUITES = "apps/api/tests/unit/scripts/";

/** Where the scripts those suites load live. */
const SCRIPT_SOURCES = "scripts/testing/";

/** A string literal, quoted or a template, its value in the second group. */
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

/** The extensions a specifier without one, or with a JavaScript one, may resolve to. */
const RESOLVED_EXTENSIONS = Object.freeze([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".jsx"]);

/** The verdicts that cover each kind of bound block. */
const ACCEPTED = Object.freeze({
  deletion: Object.freeze(["SAFE", "BEHAVIOUR-CHANGED"]),
  rewrite: Object.freeze(["GAIN", "BEHAVIOUR-CHANGED"]),
});

/** The order the gate prints its listed and refused blocks in. */
const CLASS_ORDER = Object.freeze([
  "refused",
  "behaviour change",
  "live",
  "no-collector",
  "playwright",
  "self-contained",
  "moved",
]);

/** node:test's live tier, whose tests need a running API. */
const LIVE_TIER = /^node:.*#live$/;

/** A Playwright configuration, whose tests need a built portal. */
const PLAYWRIGHT = /^playwright:/;

/**
 * The modules through which a test reaches nothing outside its own file: the test frameworks and
 * Node's event emitter. A test whose every specifier is one of them exercises no source of the
 * repository, so no mutation of a source can turn it red.
 */
const SELF_CONTAINED_MODULES = Object.freeze([
  "vitest",
  "node:test",
  "node:assert",
  "node:assert/strict",
  "assert",
  "assert/strict",
  "events",
  "node:events",
]);

/**
 * The names through which a test reaches a file, a process, the network or a module loader
 * wherever they stand: a word of the text that is one of them, in a comment and a string too,
 * keeps the test out of the self-contained class, and so does a word that begins `__vite`.
 */
const WAY_OUT_NAMES = Object.freeze([
  "eval",
  "Function",
  "Reflect",
  "globalThis",
  "getBuiltinModule",
  "XMLHttpRequest",
  "EventSource",
  "importScripts",
  "require",
  "__dirname",
  "__filename",
]);

/** The globals that reach a process or the network once a member, an index or a call follows. */
const REACHING_GLOBALS = Object.freeze(["process", "fetch"]);

/** The constructors that open a process or a connection when `new` reaches them. */
const CONSTRUCTED = Object.freeze(["WebSocket", "Worker"]);

/** The test frameworks' objects whose members load modules: vitest's `vi`, its alias `vitest`, and `jest`. */
const LOADER_OBJECTS = Object.freeze(["vi", "vitest", "jest"]);

/** The members of those objects that load or mock a module named by their first argument. */
const LOADERS = Object.freeze([
  "mock",
  "doMock",
  "unmock",
  "doUnmock",
  "importActual",
  "importMock",
]);

/** A word of the text: a run of identifier characters that no identifier character precedes. */
const WORD =
  /(?<![\p{ID_Continue}$\p{Join_Control}])[\p{ID_Start}$_][\p{ID_Continue}$\p{Join_Control}]*/gu;

/**
 * What a static import's clause, a loader's member and a constructor's name are read with, where
 * each starts: a run of identifier characters, wider than `WORD` on purpose. It takes a digit
 * first and a backslash anywhere, so a name written with an escape is read whole, as one name no
 * list holds, instead of ending at the backslash as a shorter name a list might hold.
 */
const IDENTIFIER = /[\p{ID_Continue}\p{Join_Control}$\\]+/uy;

/**
 * A Unicode escape: it can spell any name of the lists, so one that spells an ASCII letter, a
 * digit, `_` or `$` keeps the test out.
 */
const UNICODE_ESCAPE = /\\u(?:\{([0-9a-fA-F]+)\}|([0-9a-fA-F]{4}))/g;

/**
 * @typedef {"deletion" | "rewrite"} Kind
 * @typedef {{ pattern: string, targets: string[], scope: string }} Alias `scope` is the
 *   repository-relative directory of the config that declares the mapping, `""` for the root: the
 *   mapping resolves a specifier of a module under that directory only.
 * @typedef {{ base: string | null, head: string | null }} Hashes
 * @typedef {{ id: string, path: string, framework: string, collectors: readonly string[] | null, bodyHash: string }} LedgerBlock
 * @typedef {{ blocks: Map<string, LedgerBlock>, paths: Set<string>, helpers: Set<string>, tests: Set<string>, tiers: { live: number, noCollector: number, playwright: number } }} LedgerIndex
 *   `tests` holds the path of every row that holds a block.
 * @typedef {{ helper: string, sources: string[] }} Hop A changed test helper a test imports, with
 *   the changed sources the helper imports.
 * @typedef {{ id: string, path: string, headPath: string, framework: string, collectors: readonly string[] | null, kind: Kind, hashes: Hashes, movedTo: string | null }} Bound
 * @typedef {{ cls: string, id: string, kind: Kind, detail: string }} Entry
 * @typedef {{ id: string, kind: string, verdict: string, blocks: { id: string, bodyHash: Hashes }[] }} RecordCase
 * @typedef {{ file: string, cases: RecordCase[] }} CommittedRecord
 * @typedef {{ specifier: string, end: number }} Reach A form that names a module: its specifier and
 *   the index its form ends at.
 * @typedef {{ imports: ReadonlyMap<string, readonly string[]>, hops?: ReadonlyMap<string, readonly Hop[]>, literals?: ReadonlyMap<string, readonly string[]> }} Reads
 *   Per block id, the changed sources its test imports directly, the changed test helpers through
 *   which it reaches one, and the changed scripts it names in a string literal.
 */

/**
 * @description Says whether a value is a plain object.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @description Compares two strings by code unit, the order every list here is printed in.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function byCodeUnit(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * @description The repository-relative paths one resolved base may name: itself, the TypeScript
 *   source a JavaScript name stands for, the name with each extension, and a directory's index.
 * @param {string} joined
 * @returns {string[]}
 */
function formsOf(joined) {
  return [
    joined,
    joined.replace(/\.(m|c)?js$/, ".$1ts"),
    joined.replace(/\.jsx$/, ".tsx"),
    ...RESOLVED_EXTENSIONS.map((extension) => `${joined}${extension}`),
    ...RESOLVED_EXTENSIONS.map((extension) => `${joined}/index${extension}`),
  ];
}

/**
 * @description Reads the path mappings of a parsed tsconfig: each `compilerOptions.paths` pattern
 *   whose targets are a list, with each of its string targets joined under the config's directory
 *   and the config's own `baseUrl` (`.` when it declares none) and normalized. A relative target
 *   under a relative `baseUrl` lands where TypeScript resolves it; an absolute target or `baseUrl`,
 *   which TypeScript takes as it stands, lands under the config's directory instead. Its `extends`
 *   is not followed.
 * @param {unknown} tsconfig
 * @param {string} [dir] The config's directory, repository-relative, `""` for the root; it is also
 *   the scope of every mapping returned.
 * @returns {Alias[]}
 */
export function pathAliasesOf(tsconfig, dir = "") {
  const options = isObject(tsconfig) ? tsconfig["compilerOptions"] : undefined;
  const paths = isObject(options) ? options["paths"] : undefined;
  if (!isObject(options) || !isObject(paths)) return [];
  const baseUrl = typeof options["baseUrl"] === "string" ? options["baseUrl"] : ".";
  return Object.entries(paths).flatMap(([pattern, targets]) =>
    Array.isArray(targets)
      ? [
          {
            pattern,
            targets: targets
              .filter((target) => typeof target === "string")
              .map((target) => path.posix.normalize(path.posix.join(dir, baseUrl, target))),
            scope: dir,
          },
        ]
      : []
  );
}

/**
 * @description Says whether a mapping governs a module: a root mapping governs every module, and a
 *   workspace's own mapping the modules under its directory.
 * @param {Alias} alias
 * @param {string} file The module, repository-relative.
 * @returns {boolean}
 */
function governs(alias, file) {
  return alias.scope === "" || file.startsWith(`${alias.scope}/`);
}

/**
 * @description The bases a bare specifier names through the path mappings: an exact pattern's
 *   targets, or a `*` pattern's targets with the captured part in place of their `*`.
 * @param {string} specifier
 * @param {readonly Alias[]} aliases
 * @returns {string[]}
 */
function aliasTargets(specifier, aliases) {
  return aliases.flatMap(({ pattern, targets }) => {
    const star = pattern.indexOf("*");
    if (star === -1) return pattern === specifier ? targets : [];
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    const fits =
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix);
    if (!fits) return [];
    const captured = specifier.slice(prefix.length, specifier.length - suffix.length);
    // TypeScript substitutes the captured part for a target's one `*` and refuses a target
    // holding more than one (TS5062), so the substitution splits the target at its first `*`.
    return targets.map((target) => {
      const at = target.indexOf("*");
      return at === -1 ? target : target.slice(0, at) + captured + target.slice(at + 1);
    });
  });
}

/**
 * @description Every repository-relative path a module imports directly: its relative specifiers
 *   resolved against its own directory, and its bare specifiers by the mappings of `aliases` that
 *   govern it. A string literal that holds a path is not an import, and is not read.
 * @param {string} file The module, repository-relative.
 * @param {string} text
 * @param {readonly Alias[]} [aliases]
 * @returns {Set<string>}
 */
function namedFiles(file, text, aliases = []) {
  const governing = aliases.filter((alias) => governs(alias, file));
  /** @type {Set<string>} */
  const named = new Set();
  for (const match of text.matchAll(SPECIFIER)) {
    const specifier = match[1] ?? match[2] ?? match[3] ?? "";
    const bases = specifier.startsWith(".")
      ? [path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier))]
      : aliasTargets(specifier, governing);
    for (const base of bases) for (const form of formsOf(base)) named.add(form);
  }
  return named;
}

/**
 * @description Says whether a module imports the subject directly by a relative specifier: the
 *   rule the mutation tool's default scope uses.
 * @param {string} file The module, repository-relative.
 * @param {string} text
 * @param {string} subject Repository-relative.
 * @returns {boolean}
 */
export function importsSubject(file, text, subject) {
  return namedFiles(file, text).has(subject);
}

/**
 * @description The changed sources a test imports directly, by a relative specifier or a bare
 *   one that a mapping governing the test maps.
 * @param {string} file The test, repository-relative.
 * @param {string} text Its text on the side the block is read at.
 * @param {readonly string[]} sources The changed files that are no ledger row.
 * @param {readonly Alias[]} aliases
 * @returns {string[]} Sorted.
 */
export function changedImports(file, text, sources, aliases) {
  const named = namedFiles(file, text, aliases);
  return sources.filter((source) => named.has(source)).sort(byCodeUnit);
}

/**
 * @description The changed sources a test reaches through one changed test helper: each helper of
 *   `helpers` the test imports directly, with the changed sources that helper imports directly, by
 *   the rules of `changedImports`. One hop only: what a helper imports is never followed further, so
 *   a helper that only reaches a source through another helper reaches nothing.
 * @param {string} file The test, repository-relative.
 * @param {string} text Its text on the side the block is read at.
 * @param {ReadonlyMap<string, string>} helpers Each row of shape `helper` of the base ledger that
 *   the change modifies or deletes, with its text on the side the block is read at.
 * @param {readonly string[]} sources The changed files that are no ledger row.
 * @param {readonly Alias[]} aliases
 * @returns {Hop[]} The helpers that import a changed source, sorted by helper.
 */
export function changedHelperImports(file, text, helpers, sources, aliases) {
  const named = namedFiles(file, text, aliases);
  return [...helpers]
    .filter(([helper]) => named.has(helper))
    .map(([helper, helperText]) => ({
      helper,
      sources: changedImports(helper, helperText, sources, aliases),
    }))
    .filter((hop) => hop.sources.length > 0)
    .sort((left, right) => byCodeUnit(left.helper, right.helper));
}

/**
 * @description Says whether a character opens a quoted or a template literal.
 * @param {string} char
 * @returns {boolean}
 */
function isQuote(char) {
  return char === '"' || char === "'" || char === "`";
}

/**
 * @description Where the quoted or template literal that starts at `at` stops: the index of its
 *   closing quote, of the line end that stops a quoted literal never closed on its line, or past the
 *   text's end. An escaped character never closes it. Every read of a literal here uses it.
 * @param {string} text
 * @param {number} at The index of its opening quote.
 * @returns {number}
 */
function stringEndAt(text, at) {
  const quote = text[at];
  let end = at + 1;
  while (end < text.length && text[end] !== quote && (quote === "`" || text[end] !== "\n")) {
    end += text[end] === "\\" ? 2 : 1;
  }
  return end;
}

/**
 * @description Where the comment that starts at `at` ends: at its line's end for `//`, the line end
 *   left out, after its closing `*\/` for a block comment, at the text's end for a block comment
 *   never closed, and at `at` itself when no comment starts there. Every read of a comment here
 *   uses it.
 * @param {string} text
 * @param {number} at
 * @returns {number}
 */
function commentEndAt(text, at) {
  if (text.startsWith("//", at)) {
    const end = text.indexOf("\n", at);
    return end === -1 ? text.length : end;
  }
  if (text.startsWith("/*", at)) {
    const end = text.indexOf("*/", at + 2);
    return end === -1 ? text.length : end + 2;
  }
  return at;
}

/**
 * @description A module's text with its `//` and `/* … *\/` comments replaced by a space,
 *   string-aware: a comment marker inside a quoted or template literal is kept. A quoted literal
 *   ends at its line's end when it is not closed there.
 * @param {string} text
 * @returns {string}
 */
function withoutComments(text) {
  let kept = "";
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? "";
    const comment = commentEndAt(text, at);
    if (isQuote(char)) {
      const end = stringEndAt(text, at);
      kept += text.slice(at, end + 1);
      at = end + 1;
    } else if (comment > at) {
      kept += " ";
      at = comment;
    } else {
      kept += char;
      at += 1;
    }
  }
  return kept;
}

/**
 * @description A module's text with the inside of every quoted and template literal replaced by
 *   spaces, quotes kept, so the result has the text's length and its offsets line up with it. A
 *   quoted literal ends at its line's end when it is not closed there. The text must already be
 *   free of comments.
 * @param {string} text
 * @returns {string}
 */
function withoutLiteralBodies(text) {
  let masked = "";
  let at = 0;
  while (at < text.length) {
    const char = text[at] ?? "";
    if (isQuote(char)) {
      const end = stringEndAt(text, at);
      const close = Math.min(end, text.length - 1);
      masked +=
        char + " ".repeat(Math.max(close - at - 1, 0)) + (end < text.length ? text[end] : "");
      at = end + 1;
    } else {
      masked += char;
      at += 1;
    }
  }
  return masked.slice(0, text.length);
}

/** One whole string literal, nothing around it. */
const WHOLE_LITERAL = /^(["'`])((?:\\.|(?!\1)[^\\\n])*)\1$/;

/**
 * @description The arguments of the call whose opening parenthesis is at `open`: the text between
 *   its top-level commas, split string-aware and with nested brackets kept whole. The text must
 *   already be free of comments.
 * @param {string} text
 * @param {number} open Index of the call's `(`.
 * @returns {string[]} The trimmed arguments; empty when the call is not closed. A literal that never
 *   ends leaves the call unclosed too, so it yields no argument and the gate refuses the block.
 */
function callArguments(text, open) {
  /** @type {string[]} */
  const args = [];
  let depth = 0;
  let from = open + 1;
  let at = open;
  while (at < text.length) {
    const char = text[at] ?? "";
    if (isQuote(char)) {
      at = stringEndAt(text, at) + 1;
      continue;
    }
    if (char === "(" || char === "[" || char === "{") depth += 1;
    if (char === ")" || char === "]" || char === "}") {
      depth -= 1;
      if (depth === 0) {
        args.push(text.slice(from, at).trim());
        return args.filter((arg) => arg !== "");
      }
    }
    if (char === "," && depth === 1) {
      args.push(text.slice(from, at).trim());
      from = at + 1;
    }
    at += 1;
  }
  return [];
}

/**
 * @description The paths a test builds with `path.join`: in each call written `path.join(...)`,
 *   each maximal run of consecutive string-literal arguments, joined with `/`. An argument that is
 *   not one whole string literal (an identifier, a call, a template with a substitution) ends a
 *   run, so each run stands on its own. A call is read only where it is written in code: the text
 *   `path.join(` inside a quoted or template literal is not a call, and neither is a callee that
 *   only ends with the name. Other ways to build a path (`path.resolve`, concatenation, a template
 *   literal, a bare `join` import) are not read. The text must already be free of comments.
 * @param {string} text
 * @returns {string[]}
 */
function joinedRuns(text) {
  /** @type {string[]} */
  const runs = [];
  for (const call of withoutLiteralBodies(text).matchAll(/(?<![\w$.])path\.join\s*\(/g)) {
    /** @type {string[]} */
    let run = [];
    const flush = () => {
      if (run.length > 0) runs.push(run.join("/"));
      run = [];
    };
    for (const arg of callArguments(text, call.index + call[0].length - 1)) {
      const literal = WHOLE_LITERAL.exec(arg);
      const value = literal?.[2];
      if (value === undefined || value.includes("${")) flush();
      else run.push(value);
    }
    flush();
  }
  return runs;
}

/**
 * @description The changed scripts a script suite names in a string literal: for a test under
 *   `apps/api/tests/unit/scripts/`, each changed source under `scripts/testing/` that a literal's
 *   whole value equals or ends with after a `/`, or that a run of consecutive literal arguments of
 *   one `path.join` call, joined with `/`, equals or ends with after a `/`, read once the test's
 *   comments are stripped, so a path written only in a comment names nothing. A template literal
 *   with a substitution, a run broken by a non-literal argument, and any other way of building a
 *   path (`path.resolve`, concatenation, a template literal, a bare `join`) name nothing either; a
 *   regular-expression literal holding a quote can hide what follows it on its line.
 * @param {string} file The test, repository-relative.
 * @param {string} text Its text on the side the block is read at.
 * @param {readonly string[]} sources The changed files that are no ledger row.
 * @returns {string[]} Sorted.
 */
export function changedLiterals(file, text, sources) {
  if (!file.startsWith(SCRIPT_SUITES)) return [];
  const code = withoutComments(text);
  const values = [
    ...[...code.matchAll(LITERAL)]
      .map((match) => match[2] ?? "")
      .filter((value) => !value.includes("${")),
    ...joinedRuns(code),
  ];
  return sources
    .filter(
      (source) =>
        source.startsWith(SCRIPT_SOURCES) &&
        values.some((value) => value === source || value.endsWith(`/${source}`))
    )
    .sort(byCodeUnit);
}

/**
 * @description The index after the whitespace and comments that start at `at`; an unclosed block
 *   comment runs to the text's end.
 * @param {string} text
 * @param {number} at
 * @returns {number}
 */
function skipGap(text, at) {
  let index = at;
  while (index < text.length) {
    const comment = commentEndAt(text, index);
    if (comment > index) index = comment;
    else if (/\s/.test(text[index] ?? "")) index += 1;
    else break;
  }
  return index;
}

/**
 * @description The quoted literal that starts at `at` and closes on its line: its raw text between
 *   the quotes, escapes left as written, so a literal holding an escape never equals an allowlisted
 *   name; `null` when no such literal starts there (a template, an unclosed quote, anything else).
 * @param {string} text
 * @param {number} at
 * @returns {{ value: string, end: number } | null} Its raw value and the index after its quote.
 */
function quotedAt(text, at) {
  const quote = text[at];
  if (quote !== '"' && quote !== "'") return null;
  const end = stringEndAt(text, at);
  return text[end] === quote ? { value: text.slice(at + 1, end), end: end + 1 } : null;
}

/**
 * @description What the call whose `(` is at `open` names: a first argument that is one quoted
 *   literal followed by `)` or `,`; `null` for any other first argument, which the read cannot follow.
 * @param {string} text
 * @param {number} open
 * @returns {Reach | null}
 */
function callAt(text, open) {
  const literal = quotedAt(text, skipGap(text, open + 1));
  if (literal === null) return null;
  const after = skipGap(text, literal.end);
  return text[after] === ")" || text[after] === ","
    ? { specifier: literal.value, end: after }
    : null;
}

/**
 * @description The static import's or re-export's clause that starts at `at`, read through
 *   identifiers, `{`, `}`, `,`, `*`, string names, whitespace and comments, the only text such a
 *   clause holds, up to `from` and a quote: the form it opens, `"out"` when the read cannot follow
 *   that form to its specifier or the clause renames a loader object (`vi as v`), and `null` when
 *   other text comes first, so the words open no form.
 * @param {string} text
 * @param {number} at
 * @returns {Reach | "out" | null}
 */
function clauseAt(text, at) {
  let index = skipGap(text, at);
  let previous = "";
  while (index < text.length) {
    const char = text[index] ?? "";
    if (char === '"' || char === "'") {
      const name = quotedAt(text, index);
      if (name === null) return null;
      previous = name.value;
      index = name.end;
    } else if ("{},*".includes(char)) {
      previous = "";
      index += 1;
    } else {
      IDENTIFIER.lastIndex = index;
      const word = IDENTIFIER.exec(text)?.[0];
      if (word === undefined) return null;
      if (word === "as" && LOADER_OBJECTS.includes(previous)) return "out";
      index += word.length;
      const quote = skipGap(text, index);
      if (word === "from" && (text[quote] === '"' || text[quote] === "'")) {
        const literal = quotedAt(text, quote);
        return literal === null ? "out" : { specifier: literal.value, end: literal.end };
      }
      previous = word;
    }
    index = skipGap(text, index);
  }
  return null;
}

/**
 * @description Says whether the text after a `new` reaches a constructor of `CONSTRUCTED`, read
 *   through parentheses, whitespace, comments and the members of a qualified name.
 * @param {string} text
 * @param {number} at The index after the `new` and its gap.
 * @returns {boolean}
 */
function constructsAWayOut(text, at) {
  let index = at;
  while (text[index] === "(") index = skipGap(text, index + 1);
  while (index < text.length) {
    IDENTIFIER.lastIndex = index;
    const name = IDENTIFIER.exec(text)?.[0];
    if (name === undefined) return false;
    if (CONSTRUCTED.includes(name)) return true;
    index = skipGap(text, index + name.length);
    if (text.startsWith("?.", index)) index = skipGap(text, index + 2);
    else if (text[index] === ".") index = skipGap(text, index + 1);
    else return false;
  }
  return false;
}

/**
 * @description What a loader object (`vi`, `vitest`, `jest`) at hand reaches: a member of
 *   `LOADERS`, named or under a quoted key, called at once with a readable specifier is a form; any
 *   other member loads nothing; the object named any other way (a value, a destructuring, an
 *   argument), a computed key the read cannot follow and a loader not called at once are `"out"`.
 * @param {string} text
 * @param {number} at The index after the object's name and its gap.
 * @returns {Reach | "out" | null}
 */
function loaderAt(text, at) {
  let index = at;
  if (text.startsWith("?.", index)) index = skipGap(text, index + 2);
  else if (text[index] === ".") index = skipGap(text, index + 1);
  else if (text[index] !== "[") return "out";
  let member = "";
  if (text[index] === "[") {
    const key = quotedAt(text, skipGap(text, index + 1));
    const close = key === null ? index : skipGap(text, key.end);
    if (key === null || text[close] !== "]") return "out";
    member = key.value;
    index = close + 1;
  } else {
    IDENTIFIER.lastIndex = index;
    member = IDENTIFIER.exec(text)?.[0] ?? "";
    index += member.length;
  }
  if (!LOADERS.includes(member)) return null;
  let open = skipGap(text, index);
  if (text.startsWith("?.", open)) open = skipGap(text, open + 2);
  return (text[open] === "(" ? callAt(text, open) : null) ?? "out";
}

/**
 * @description What one word of a test reaches: `"out"` for a way out, or for a form that names a
 *   module the read cannot follow to its specifier; the form and its specifier; or `null`.
 * @param {string} text
 * @param {string} word
 * @param {number} end The index after the word.
 * @returns {Reach | "out" | null}
 */
function reachOf(text, word, end) {
  if (WAY_OUT_NAMES.includes(word) || word.startsWith("__vite")) return "out";
  const next = skipGap(text, end);
  const char = text[next] ?? "";
  if (REACHING_GLOBALS.includes(word)) {
    const reaches = char === "." || char === "[" || char === "(" || char === "`";
    return reaches || text.startsWith("?.", next) ? "out" : null;
  }
  if (word === "new") return constructsAWayOut(text, next) ? "out" : null;
  if (LOADER_OBJECTS.includes(word)) return loaderAt(text, next);
  if (word === "import" && char === ".") return "out";
  if (word === "import" && (char === '"' || char === "'")) {
    const literal = quotedAt(text, next);
    return literal === null ? "out" : { specifier: literal.value, end: literal.end };
  }
  if (word === "import" && char === "(") return callAt(text, next) ?? "out";
  if (word !== "import" && word !== "export") return null;
  const opensAlways = (word === "import" && char === "{") || char === "*";
  return clauseAt(text, next) ?? (opensAlways ? "out" : null);
}

/**
 * @description Says whether a test reaches nothing outside its own file, read on its raw text,
 *   comments and strings included, so a name written only in a comment counts and the read errs
 *   toward `false`. It holds when every condition holds:
 *
 *   - every module specifier the text names is one of `SELF_CONTAINED_MODULES` and no mapping of
 *     `aliases` that governs the test maps it, since a mapped name loads a file of the repository;
 *   - every form that names a module is read to its specifier: a static `import … from` or
 *     `export … from` (opened by `import {`, `import *` and `export *` always, by any other
 *     `import` or `export` once its clause reaches `from` and a quote), a bare `import "…"`, a
 *     dynamic `import(…)`, and a member of `LOADERS` on `vi`, `vitest` or `jest`, named or under a
 *     quoted key, called at once; a form whose specifier is not one quoted literal closed on its
 *     line (a variable, a template, a concatenation, a type argument), whose clause cannot be read,
 *     or that renames a loader object, and a loader object named other than through a member, make
 *     it false;
 *   - the text names no way out: no word of `WAY_OUT_NAMES` and none that begins `__vite`; no
 *     `import.meta`; no `process` or `fetch` with a member, an index, a call, a tagged template or
 *     `?.` after it; no `new` that reaches `WebSocket` or `Worker`, bare, parenthesised or
 *     qualified; and no Unicode escape that spells an ASCII letter, a digit, `_` or `$`, which
 *     could spell any of them.
 *
 *   Whitespace and comments between the tokens of a form are read through, so a comment hides
 *   neither a specifier nor a way out.
 * @param {string} file The test, repository-relative: the mappings that govern it depend on it.
 * @param {string} text The test's text.
 * @param {readonly Alias[]} [aliases] The mappings of the side the text is read at.
 * @returns {boolean}
 */
export function isSelfContained(file, text, aliases = []) {
  for (const escape of text.matchAll(UNICODE_ESCAPE)) {
    const point = Number.parseInt(escape[1] ?? escape[2] ?? "", 16);
    if (point < 0x80 && /[\w$]/.test(String.fromCharCode(point))) return false;
  }
  const governing = aliases.filter((alias) => governs(alias, file));
  let skipUntil = 0;
  for (const match of text.matchAll(WORD)) {
    const at = match.index ?? 0;
    if (at < skipUntil) continue;
    const reach = reachOf(text, match[0], at + match[0].length);
    if (reach === "out") return false;
    if (reach === null) continue;
    const allowed =
      SELF_CONTAINED_MODULES.includes(reach.specifier) &&
      aliasTargets(reach.specifier, governing).length === 0;
    if (!allowed) return false;
    skipUntil = reach.end;
  }
  return true;
}

/**
 * @description Says whether Playwright runs a row and no other collector does: a row a second
 *   runner also collects is one mutation-diff can measure through that runner.
 * @param {readonly string[] | null} collectors
 * @returns {boolean}
 */
function isPlaywrightAlone(collectors) {
  return (
    collectors !== null &&
    collectors.length > 0 &&
    collectors.every((label) => PLAYWRIGHT.test(label))
  );
}

/**
 * @description Indexes a parsed `ledger.json`: every block by id with its row's path, framework and
 *   collectors, every row's path, the paths of the rows of shape `helper` and of the rows that hold
 *   a block, and how many rows node:test's live tier runs, no collector runs and Playwright alone
 *   runs.
 * @param {unknown} ledger
 * @returns {{ value: LedgerIndex } | { error: string }}
 */
export function ledgerIndexOf(ledger) {
  const files = isObject(ledger) ? ledger["files"] : undefined;
  if (!Array.isArray(files)) return { error: "has no files array" };
  /** @type {LedgerIndex} */
  const index = {
    blocks: new Map(),
    paths: new Set(),
    helpers: new Set(),
    tests: new Set(),
    tiers: { live: 0, noCollector: 0, playwright: 0 },
  };
  for (const row of files.filter(isObject)) {
    if (typeof row["path"] !== "string") continue;
    const file = row["path"];
    index.paths.add(file);
    if (row["shape"] === "helper") index.helpers.add(file);
    const listed = row["collectors"];
    const collectors = Array.isArray(listed) ? listed.map(String) : null;
    if (collectors !== null && collectors.length === 0) index.tiers.noCollector += 1;
    if (collectors?.some((label) => LIVE_TIER.test(label)) === true) index.tiers.live += 1;
    if (isPlaywrightAlone(collectors)) index.tiers.playwright += 1;
    const blocks = Array.isArray(row["blocks"]) ? row["blocks"] : [];
    for (const block of blocks.filter(isObject)) {
      const { id, bodyHash } = block;
      if (typeof id !== "string" || typeof bodyHash !== "string") continue;
      index.tests.add(file);
      index.blocks.set(id, {
        id,
        path: file,
        framework: String(row["framework"]),
        collectors,
        bodyHash,
      });
    }
  }
  return { value: index };
}

/**
 * @description The blocks a pull request binds: each base id the head lacks (a deletion, with the
 *   new id the head holds its `bodyHash` under, when one does: an id the base did not hold, so a
 *   copy that both sides hold is never a move) and each id whose `bodyHash` changed (a
 *   rewrite), sorted by id.
 * @param {LedgerIndex} base
 * @param {LedgerIndex} head
 * @returns {Bound[]}
 */
export function boundBlocks(base, head) {
  /** @type {Map<string, string>} */
  const holders = new Map();
  for (const block of head.blocks.values()) {
    if (base.blocks.has(block.id)) continue;
    const held = holders.get(block.bodyHash);
    if (held === undefined || byCodeUnit(block.id, held) < 0) holders.set(block.bodyHash, block.id);
  }
  /** @type {Bound[]} */
  const bound = [];
  for (const block of base.blocks.values()) {
    const now = head.blocks.get(block.id);
    if (now === undefined) {
      bound.push({
        ...block,
        headPath: block.path,
        kind: "deletion",
        hashes: { base: block.bodyHash, head: null },
        movedTo: holders.get(block.bodyHash) ?? null,
      });
    } else if (now.bodyHash !== block.bodyHash) {
      bound.push({
        ...block,
        headPath: now.path,
        collectors: now.collectors,
        kind: "rewrite",
        hashes: { base: block.bodyHash, head: now.bodyHash },
        movedTo: null,
      });
    }
  }
  return bound.sort((left, right) => byCodeUnit(left.id, right.id));
}

/**
 * @description Says whether a value is `{ base, head }` with a list of strings on each side.
 * @param {unknown} value
 * @returns {boolean}
 */
function isSideLists(value) {
  return (
    isObject(value) &&
    ["base", "head"].every(
      (side) =>
        Array.isArray(value[side]) &&
        /** @type {unknown[]} */ (value[side]).every((entry) => typeof entry === "string")
    )
  );
}

/**
 * @description Says whether a value is a case's block list: a non-empty list of `{ id, bodyHash:
 *   { base, head } }`, each hash a string or `null`.
 * @param {unknown} value
 * @returns {boolean}
 */
function isBlockList(value) {
  const hash = (/** @type {unknown} */ entry) => entry === null || typeof entry === "string";
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (block) =>
        isObject(block) &&
        typeof block["id"] === "string" &&
        isObject(block["bodyHash"]) &&
        hash(block["bodyHash"]["base"]) &&
        hash(block["bodyHash"]["head"])
    )
  );
}

/**
 * @description Says why one case of a record is not the tool's shape, or `null` when it is.
 * @param {unknown} entry
 * @param {number} index
 * @returns {string | null}
 */
function caseProblem(entry, index) {
  const label = isObject(entry) && typeof entry["id"] === "string" ? ` (${entry["id"]})` : "";
  const name = `case ${index + 1}${label}`;
  if (!isObject(entry)) return `${name} is not an object`;
  if (typeof entry["id"] !== "string" || entry["id"] === "") {
    return `${name}: "id" is not a non-empty string`;
  }
  if (!Object.keys(ACCEPTED).includes(String(entry["kind"]))) {
    return `${name}: "kind" is not rewrite or deletion`;
  }
  if (typeof entry["verdict"] !== "string") return `${name}: "verdict" is not a string`;
  if (!isSideLists(entry["scope"])) return `${name}: "scope" is not { base, head } lists`;
  if (!isSideLists(entry["red"])) return `${name}: "red" is not { base, head } lists`;
  if (!isBlockList(entry["blocks"])) {
    return `${name}: "blocks" is not a list of { id, bodyHash: { base, head } }`;
  }
  return null;
}

/**
 * @description Reads a record's text as the tool writes it: version 1, a `head`, a `base` and
 *   `cases`, each case with its id, kind, verdict, scope, red tests and blocks.
 * @param {string} text
 * @returns {{ value: RecordCase[] } | { error: string }}
 */
export function parseRecord(text) {
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: "it is not JSON" };
  }
  if (!isObject(parsed)) return { error: "it is not a JSON object" };
  if (parsed["version"] !== 1) return { error: '"version" is not 1' };
  for (const key of ["head", "base"]) {
    if (typeof parsed[key] !== "string") return { error: `"${key}" is not a string` };
  }
  const cases = parsed["cases"];
  if (!Array.isArray(cases)) return { error: '"cases" is not an array' };
  for (const [index, entry] of cases.entries()) {
    const problem = caseProblem(entry, index);
    if (problem !== null) return { error: problem };
  }
  return { value: /** @type {RecordCase[]} */ (cases) };
}

/**
 * @description The counted class of a block by its row's collectors: `live` for node:test's live
 *   tier, `no-collector` for a row with `collectors: []`, `playwright` for a deletion in a row
 *   Playwright alone runs, else `null`.
 * @param {Bound} block
 * @returns {{ cls: string, detail: string } | null}
 */
function countedClassOf({ collectors, kind }) {
  if (collectors === null) return null;
  if (collectors.length === 0) {
    return {
      cls: "no-collector",
      detail: "counted, not refused: no collector runs it, so mutation-diff cannot",
    };
  }
  if (collectors.some((label) => LIVE_TIER.test(label))) {
    return {
      cls: "live",
      detail:
        "counted, not refused: a live-tier test needs a running API, which mutation-diff does not start",
    };
  }
  if (kind === "deletion" && isPlaywrightAlone(collectors)) {
    return {
      cls: "playwright",
      detail:
        "counted, not refused: Playwright runs it against a built portal, which mutation-diff does not start",
    };
  }
  return null;
}

/**
 * @description The class a block takes before any record is read: moved, live, no-collector,
 *   playwright, or a behaviour change by a direct import, one hop through a changed helper or a string literal;
 *   `null` when none of them takes it.
 * @param {Bound} block
 * @param {Reads} reads
 * @returns {Entry | null}
 */
function earlyEntryOf(block, { imports, hops = new Map(), literals = new Map() }) {
  /** @type {(cls: string, detail: string) => Entry} */
  const entry = (cls, detail) => ({ cls, id: block.id, kind: block.kind, detail });
  if (block.movedTo !== null) {
    return entry("moved", `its bodyHash reappears as ${block.movedTo}`);
  }
  const counted = countedClassOf(block);
  if (counted !== null) return entry(counted.cls, counted.detail);
  const changed = imports.get(block.id) ?? [];
  if (changed.length > 0) {
    return entry(
      "behaviour change",
      `its test imports ${changed.join(", ")}, which this pull request changes`
    );
  }
  const reached = hops.get(block.id) ?? [];
  if (reached.length > 0) {
    const through = reached.map(
      (hop) => `${hop.helper}, a changed test helper that imports ${hop.sources.join(", ")}`
    );
    return entry(
      "behaviour change",
      `its test imports ${through.join("; ")}, which this pull request changes`
    );
  }
  const named = literals.get(block.id) ?? [];
  if (named.length > 0) {
    return entry(
      "behaviour change",
      `its test names ${named.join(", ")} in a string literal, which this pull request changes`
    );
  }
  return null;
}

/**
 * @description The cases of the committed records by the id of each block they list.
 * @param {readonly CommittedRecord[]} records
 * @returns {Map<string, { file: string, kase: RecordCase, hashes: Hashes }[]>}
 */
function casesByBlock(records) {
  /** @type {Map<string, { file: string, kase: RecordCase, hashes: Hashes }[]>} */
  const listed = new Map();
  for (const { file, cases } of records) {
    for (const kase of cases) {
      for (const block of kase.blocks) {
        listed.set(block.id, [
          ...(listed.get(block.id) ?? []),
          { file, kase, hashes: block.bodyHash },
        ]);
      }
    }
  }
  return listed;
}

/**
 * @description The class the committed records that name a block give it: covered, a behaviour
 *   change or refused by the strongest of their reasons; a rewrite no record names is refused with
 *   `no-record`, and a deletion no record names is `null`, which only its test's text decides.
 * @param {Bound} block
 * @param {readonly { file: string, kase: RecordCase, hashes: Hashes }[]} candidates
 * @returns {Entry | null}
 */
function recordEntryOf(block, candidates) {
  /** @type {(cls: string, detail: string) => Entry} */
  const entry = (cls, detail) => ({ cls, id: block.id, kind: block.kind, detail });
  let refusal = { rank: 0, detail: "no-record" };
  /** @type {Entry | null} */
  let changedBehaviour = null;
  /** @type {(rank: number, detail: string) => void} */
  const consider = (rank, detail) => {
    if (rank > refusal.rank) refusal = { rank, detail };
  };
  for (const { file, kase, hashes } of candidates) {
    if (hashes.base !== block.hashes.base || hashes.head !== block.hashes.head) {
      consider(
        1,
        `stale-record (${file}): a bodyHash differs from the ledgers, re-run mutation-diff`
      );
    } else if (kase.kind !== block.kind) {
      consider(2, `wrong-kind (${file}): recorded as a ${kase.kind}`);
    } else if (!ACCEPTED[block.kind].includes(kase.verdict)) {
      consider(3, `failing-verdict: ${kase.verdict} (${file})`);
    } else if (kase.verdict === "BEHAVIOUR-CHANGED") {
      changedBehaviour ??= entry("behaviour change", `BEHAVIOUR-CHANGED in ${file}`);
    } else {
      return entry("covered", `${kase.verdict} in ${file}`);
    }
  }
  if (changedBehaviour !== null) return changedBehaviour;
  if (candidates.length === 0 && block.kind === "deletion") return null;
  return entry("refused", refusal.detail);
}

/**
 * @description Gives each bound block its class, in the order the header states, reading its
 *   early class and its records once; `imports` holds, per block id, the changed sources its test
 *   names directly, and `hops` the changed test helpers through which it reaches a changed source.
 *   A deletion that no class before covered takes and no record names is left to its test's
 *   text, read at the base through `selfContainedAt`, which is asked of no other block.
 * @param {readonly Bound[]} bound
 * @param {Reads & { records: readonly CommittedRecord[] }} input
 * @param {(block: Bound) => boolean} selfContainedAt What `isSelfContained` says of the block's
 *   test as the base holds it.
 * @returns {Entry[]}
 */
export function classify(bound, { records, ...reads }, selfContainedAt) {
  const listed = casesByBlock(records);
  return bound.map(
    (block) =>
      earlyEntryOf(block, reads) ??
      recordEntryOf(block, listed.get(block.id) ?? []) ??
      settledEntryOf(block, selfContainedAt(block))
  );
}

/**
 * @description The class of a deletion left to its test's text: self-contained when that text,
 *   read at the base, reaches nothing outside itself, else refused with `no-record`.
 * @param {Bound} block
 * @param {boolean} selfContained What `isSelfContained` says of its test at the base.
 * @returns {Entry}
 */
function settledEntryOf(block, selfContained) {
  return selfContained
    ? {
        cls: "self-contained",
        id: block.id,
        kind: block.kind,
        detail: `counted, not refused: ${block.path}, read at the base, reaches nothing outside itself, so no mutation of a source can turn it red`,
      }
    : { cls: "refused", id: block.id, kind: block.kind, detail: "no-record" };
}

/**
 * @description Counts the entries of each class.
 * @param {readonly Entry[]} entries
 * @returns {{ covered: number, moved: number, live: number, noCollector: number, playwright: number, behaviour: number, selfContained: number, refused: number }}
 */
export function countsOf(entries) {
  /** @type {(cls: string) => number} */
  const count = (cls) => entries.filter((entry) => entry.cls === cls).length;
  return {
    covered: count("covered"),
    moved: count("moved"),
    live: count("live"),
    noCollector: count("no-collector"),
    playwright: count("playwright"),
    behaviour: count("behaviour change"),
    selfContained: count("self-contained"),
    refused: count("refused"),
  };
}

/**
 * @description The counted classes the head ledger no longer needs, each as the problem the gate
 *   fails on: a class that matches no row is deleted, never kept as an exemption of nothing.
 * @param {LedgerIndex} head
 * @param {number} selfContainedTests How many test files of the head ledger, rows that hold a
 *   block, reach nothing outside themselves as `isSelfContained` reads their working-tree text.
 * @returns {string[]}
 * @throws {TypeError} When the count is no whole number from zero up: a count left out would read
 *   as a class that still has its rows.
 */
export function retiredClassesOf(head, selfContainedTests) {
  if (!Number.isInteger(selfContainedTests) || selfContainedTests < 0) {
    throw new TypeError(
      `retiredClassesOf needs the count of self-contained test files, a whole number from zero up, and got ${String(selfContainedTests)}`
    );
  }
  return [
    ...(head.tiers.live === 0
      ? ["the live class matches no ledger row: delete it (its tier left the tree)"]
      : []),
    ...(head.tiers.noCollector === 0
      ? ["the no-collector class matches no ledger row: delete it (its files left the quarantine)"]
      : []),
    ...(head.tiers.playwright === 0
      ? [
          "the playwright class matches no ledger row: delete it (no test of the ledger runs under Playwright alone)",
        ]
      : []),
    ...(selfContainedTests === 0
      ? [
          "the self-contained class matches no ledger row: delete it (every test file of the ledger reaches something outside itself)",
        ]
      : []),
  ];
}

/**
 * @description The entries the gate lists, every class but covered, refused first, each class by
 *   id.
 * @param {readonly Entry[]} entries
 * @returns {Entry[]}
 */
export function listedOf(entries) {
  return entries
    .filter((entry) => entry.cls !== "covered")
    .sort(
      (left, right) =>
        CLASS_ORDER.indexOf(left.cls) - CLASS_ORDER.indexOf(right.cls) ||
        byCodeUnit(left.id, right.id)
    );
}
