// @ts-check
/**
 * @file portal-build-compare.mjs
 * @description Compares what both portals emit for the browser at two commits of one tree, so a
 *   dependency pass that moves a package the portals' build uses is read before its battery: the
 *   size check CI runs after publication says how much the portals weigh, not whether what they
 *   ship changed. It has two modes and no other.
 *
 *   RECORD. `--record <dir>` builds both portals in the checkout it lives in as the `size-limit`
 *   job of `.github/workflows/audit.yml` does: `pnpm exec turbo run build --filter=@apps/admin
 *   --filter=@apps/client`, plus `--force` so turbo replays no cached output, with that job's four
 *   variables, each a dummy the job documents (`BUILD_VARIABLES`), and of the caller's environment
 *   `PATH` and `HOME` alone: no other value of the caller's shell, `NODE_OPTIONS` and `CI` among
 *   them, reaches the build by this command's hand. The build's output goes to `<dir>/build.log`.
 *   Then it runs `pnpm exec size-limit --json` the same way, copies every file of
 *   `apps/<portal>/.next/static`, of every extension, to `<dir>/<portal>/`, and writes
 *   `<dir>/meta.json` last: `{ version: 1, commit, tree, portals: { <portal>: { files, buildId } },
 *   sizeLimit: [{ name, size }] }`, `tree` the absolute path of the checkout with its links resolved
 *   and `buildId` the one `apps/<portal>/.next/BUILD_ID` holds. A size-limit run that exits 1 over a
 *   threshold and prints its figures is recorded. Before it builds, it refuses a `<dir>` that is
 *   relative, inside this checkout (its links resolved; it checks no other working tree of the
 *   repository), a symbolic link, or neither absent nor an empty directory; an environment file
 *   Next would load into a portal's build (`ENVIRONMENT_FILES`), whose name it tests and which it
 *   never opens; and a tree with an uncommitted change or an untracked file. After the build, it
 *   refuses a build or a size-limit run that failed, a build that changed the tree, a portal whose
 *   `static` is missing, is reached through a link, holds no file or holds anything but files and
 *   directories, and a `BUILD_ID` that holds no build id. No refusal writes `meta.json`, so no
 *   refusal leaves a record `--compare` accepts.
 *
 *   COMPARE. `--compare <base dir> <tip dir>` reads two records and prints, per portal, how many
 *   files are identical (same path, same bytes), then each file that differs in identifiers only
 *   and each that changed, with both names and lengths, and each the tip added and each it removed,
 *   with its length; then both size-limit figures of each check with their difference. Files pair
 *   by path; a file left over pairs with one whose masked text is equal; anything else is added or
 *   removed. It refuses the same directory given twice, a record with no `meta.json`, one of another
 *   version or one it cannot read, a portal whose files are not the count its `meta.json` gives or
 *   hold a symbolic link, and two records made at two paths: a build embeds values that depend on
 *   where its tree lives.
 *
 *   THE MASK. Two files differ in identifiers only when their masked texts are equal and every
 *   value the mask took is one renaming for the whole portal: each base value stands for one tip
 *   value in every file, and the reverse, or every file that disagrees is changed. A value both
 *   records hold is never masked, so only one a record holds and the other does not can be renamed.
 *   The mask reads `.js` and `.css` files that decode as UTF-8 and hold no NUL; any other file is
 *   compared by its bytes. It takes four identifiers: the debug id Sentry injects, in its prologue
 *   and in its closing `//# debugId=` comment (`DEBUG_ID_PROLOGUE`, `DEBUG_ID_COMMENT`); the exact
 *   path, from `static`, of a file of the portal, where nothing that continues a name follows it;
 *   the record's own commit in `release:"<commit>"`, the release Sentry is given, and no other
 *   commit; and Turbopack's module ids, read from the syntax of each script with the TypeScript
 *   parser. A module id is a number a record declares, an element of the array a chunk hands to
 *   Turbopack's runtime (`(globalThis.TURBOPACK||…).push([script, <id>…, <factory>…])`), and a
 *   number in a factory names one only in the runtime's own calls on that factory's first
 *   parameter (`t.i(N)`, `t.r(N)`, `t.A(N)`, `t.s([…],N)`, the loader's `t.v(r=>….then(()=>r(N)))`)
 *   or in `runtimeModuleIds:[N]`, and only when N is declared in its own record. A script the
 *   parser reads with an error declares and names nothing. One-letter names the minifier chose are
 *   not masked, nor is any other number. The directory Next names after its build id, a value it
 *   draws on every build, is read as one directory in both records when the other record holds no
 *   directory of that name.
 *
 *   NOT COMPARED: `.next/server`. It holds the key each build draws to encrypt Server Actions
 *   (`server-reference-manifest.json`), which a record must not copy, its build id inside page and
 *   payload files, and source maps.
 *
 *   GIT. It runs `git --no-optional-locks status --porcelain --untracked-files=all` and `git
 *   rev-parse --verify HEAD` through `lib/git-environment.mjs`, and nothing else: it moves no ref,
 *   no `HEAD` and no index. The reader checks each commit out.
 *
 *   EXIT CODES. `--compare`: 0 every file of both portals identical and every figure equal; 1 any
 *   file identifiers only, changed, added or removed, or any figure that differs; 2 a usage error
 *   or a record it refuses. `--record`: 0 recorded; 2 a usage error or a refusal.
 *
 *   Usage: `node scripts/testing/portal-build-compare.mjs --record <dir>` and `node
 *   scripts/testing/portal-build-compare.mjs --compare <base dir> <tip dir>`, in the order `USAGE`
 *   gives.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TextDecoder } from "node:util";
import { gitEnvironment } from "./lib/git-environment.mjs";
import { isEntryPoint } from "./lib/script-entry.mjs";
import { escapeControls } from "./lib/terminal-text.mjs";

const PREFIX = "portal-build-compare: ";
const USAGE = Object.freeze([
  "usage: node scripts/testing/portal-build-compare.mjs --record <dir>",
  "       node scripts/testing/portal-build-compare.mjs --compare <base dir> <tip dir>",
  "order: 1. at the tip: --record <tip-a>, --record <tip-b>, --compare <tip-a> <tip-b>; a build that is",
  "          not repeatable (exit 1) makes the next comparison worthless",
  "       2. check the base out in the same worktree, pnpm install --frozen-lockfile, --record <base>",
  "       3. --compare <base> <tip-a>",
  "       4. check the tip out again and pnpm install --frozen-lockfile",
]);
const EXIT = Object.freeze({ SAME: 0, DIFFERENT: 1, REFUSED: 2 });
const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const PORTALS = Object.freeze(["admin", "client"]);
/** The build step of the `size-limit` job of `.github/workflows/audit.yml`, plus `--force`. */
const BUILD = Object.freeze([
  "exec",
  "turbo",
  "run",
  "build",
  "--filter=@apps/admin",
  "--filter=@apps/client",
  "--force",
]);
/** The command that job's capture step runs, whose report it uploads. */
const SIZE_LIMIT = Object.freeze(["exec", "size-limit", "--json"]);
/**
 * The four variables of that job: a database URL no build connects to, for the Prisma
 * configuration the portals' build loads, and a DSN under the reserved `.invalid` domain, which
 * the job inlines so its Sentry probe can see Sentry initialize, and which never resolves.
 */
const BUILD_VARIABLES = Object.freeze({
  DATABASE_URL: "postgresql://audit:audit@localhost:5432/audit",
  SHADOW_DATABASE_URL: "postgresql://audit:audit@localhost:5432/audit_shadow",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_PUBLIC_SENTRY_DSN: "https://public@o0.ingest.invalid/0",
});
/**
 * The files a production `next build` loads from the app's directory, and inlines the
 * `NEXT_PUBLIC_*` values of in what the browser receives
 * (https://nextjs.org/docs/app/guides/environment-variables#environment-variable-load-order).
 * Git ignores them, so the clean-tree check cannot see them.
 */
const ENVIRONMENT_FILES = Object.freeze([
  ".env.production.local",
  ".env.local",
  ".env.production",
  ".env",
]);
const STATUS = Object.freeze([
  "--no-optional-locks",
  "status",
  "--porcelain",
  "--untracked-files=all",
]);
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
/** Next's own build ids are 21 characters of this alphabet; a configured one may be longer. */
const BUILD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const BUILD_ID_KEY = "\u0000build id";
const MASKED_EXTENSIONS = Object.freeze([".js", ".css"]);
const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
/** Read from `n&&((e._debugIds|| (e._debugIds={}))[n]="0ec640ef-95b5-8939-3ae1-777cea32dc38")}`. */
const DEBUG_ID_PROLOGUE = new RegExp(
  `(?<=\\(e\\._debugIds=\\{\\}\\)\\)\\[n\\]=")${UUID}(?=")`,
  "g"
);
/** Read from `//# debugId=0ec640ef-95b5-8939-3ae1-777cea32dc38`, the script's last line. */
const DEBUG_ID_COMMENT = new RegExp(`(?<=^//# debugId=)${UUID}$`, "gm");
/** The runtime's import, require and async import, which take a module id first: `t.i(49449)`. */
const CONTEXT_IMPORTS = Object.freeze(["i", "r", "A"]);
/** Read from `release:"d8d3b05b17b672bd6d516b114a0c04e6cf2a8524"`, the options Sentry is given. */
const RELEASE = 'release:"';

/**
 * @typedef {import("typescript")} TypeScript
 * @typedef {import("typescript").Node} SyntaxNode
 * @typedef {{ start: number, end: number, kind: string, value: string }} Site
 * @typedef {{ name: string, size: number }} Figure
 * @typedef {{ files: number, buildId: string }} PortalMeta
 * @typedef {{ commit: string, tree: string, portals: Record<string, PortalMeta>,
 *   sizeLimit: Figure[] }} Meta
 * @typedef {{ dir: string, meta: Meta, files: Record<string, string[]> }} ReadRecord
 * @typedef {{ path: string, key: string, bytes: Buffer, text: string | null, declared: Site[],
 *   named: Site[], debugIds: Site[] }} Emitted
 * @typedef {{ ids: Set<string>, debugIds: Set<string>, names: Set<string>, commit: string }} Holds
 * @typedef {{ digest: string, values: Array<[string, string]> }} Masked
 * @typedef {{ exitCode: number, stdout: string[], stderr: string[] }} Outcome
 */

/** @type {TypeScript | undefined} */
let parser;
/** @returns {TypeScript} The parser, loaded on the first script read, since `--record` needs none. */
const typescript = () =>
  (parser ??= /** @type {TypeScript} */ (createRequire(import.meta.url)("typescript")));

/**
 * @param {string} reason
 * @returns {Outcome}
 */
const refuse = (reason) => ({
  exitCode: EXIT.REFUSED,
  stdout: [],
  stderr: [escapeControls(`${PREFIX}${reason}`)],
});

/**
 * @param {readonly string[]} args
 * @returns {{ ran: string[] } | { failed: string }} What git printed, line by line, or why not.
 */
function git(args) {
  const ran = spawnSync("git", [...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: gitEnvironment(process.env),
  });
  if (ran.error !== undefined || ran.status !== 0) {
    return { failed: `git ${args.join(" ")} failed (${endOf(ran)})` };
  }
  return { ran: ran.stdout.split("\n").filter((line) => line !== "") };
}

/**
 * @param {import("node:child_process").SpawnSyncReturns<unknown>} ran
 * @returns {string} How a program ended: its exit code, the signal that killed it, or why it
 *   could not start.
 */
function endOf(ran) {
  if (ran.error !== undefined) return `could not be started: ${ran.error.message}`;
  if (ran.status === null) return `killed by ${String(ran.signal)}`;
  return `exit ${String(ran.status)}`;
}

/**
 * @param {string[]} changes Lines of `git status --porcelain`.
 * @returns {string} The first and how many more.
 */
const firstOf = (changes) =>
  `${JSON.stringify(changes[0] ?? "")} and ${String(changes.length - 1)} more`;

/**
 * @description The path a directory would have with every link of its existing part resolved.
 * @param {string} directory An absolute, normalized path.
 * @returns {string} The real path of its nearest existing ancestor, with the rest appended.
 */
function realOf(directory) {
  /** @type {string[]} */
  const rest = [];
  let current = directory;
  for (;;) {
    try {
      return path.join(realpathSync(current), ...rest);
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return directory;
      rest.unshift(path.basename(current));
      current = parent;
    }
  }
}

/**
 * @description Every file under a directory, by its path from it with `/` between names, and
 *   nothing that is neither a file nor a directory.
 * @param {string} directory
 * @param {string} label How a problem names the directory.
 * @returns {{ files: string[] } | { problem: string }}
 */
function listFiles(directory, label) {
  try {
    if (!lstatSync(directory).isDirectory()) return { problem: `${label} is not a directory` };
  } catch {
    return { problem: `${label} is not a directory` };
  }
  /** @type {string[]} */
  const files = [];
  /** @type {string[]} */
  const pending = [""];
  for (let relative = pending.pop(); relative !== undefined; relative = pending.pop()) {
    for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      const file = relative === "" ? entry.name : `${relative}/${entry.name}`;
      if (entry.isDirectory()) pending.push(file);
      else if (entry.isFile()) files.push(file);
      else return { problem: `${label}/${file} is not a regular file` };
    }
  }
  return { files: files.sort() };
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * @description Reads the figures of `size-limit --json`, or of a record: each check's name and its
 *   size in bytes.
 * @param {unknown} value
 * @returns {Figure[] | null} The figures, or `null` when there is none or one is malformed.
 */
function figuresOf(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  /** @type {Figure[]} */
  const figures = [];
  for (const entry of value) {
    const name = isObject(entry) ? entry.name : undefined;
    const size = isObject(entry) ? entry.size : undefined;
    if (typeof name !== "string" || typeof size !== "number" || !Number.isSafeInteger(size)) {
      return null;
    }
    if (size < 0) return null;
    figures.push({ name, size });
  }
  return figures;
}

/**
 * @param {string} text The text of a record's `meta.json`.
 * @returns {{ meta: Meta } | { problem: string }}
 */
function parseMeta(text) {
  /** @type {unknown} */
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return { problem: "it is not JSON" };
  }
  if (!isObject(value)) return { problem: "it is not an object" };
  if (value.version !== 1) return { problem: "its version is not 1" };
  const { commit, tree, portals } = value;
  if (typeof commit !== "string" || !COMMIT.test(commit)) return { problem: "it names no commit" };
  if (typeof tree !== "string" || !path.isAbsolute(tree)) {
    return { problem: "it names no absolute tree" };
  }
  /** @type {Record<string, PortalMeta>} */
  const read = {};
  for (const portal of PORTALS) {
    const entry = isObject(portals) ? portals[portal] : undefined;
    const files = isObject(entry) ? entry.files : undefined;
    const buildId = isObject(entry) ? entry.buildId : undefined;
    if (typeof files !== "number" || !Number.isSafeInteger(files) || files < 1) {
      return { problem: `${portal} has no file count and build id` };
    }
    if (typeof buildId !== "string" || !BUILD_ID.test(buildId)) {
      return { problem: `${portal} has no file count and build id` };
    }
    read[portal] = { files, buildId };
  }
  const sizeLimit = figuresOf(value.sizeLimit);
  if (sizeLimit === null) return { problem: "it holds no size-limit figure" };
  return { meta: { commit, tree, portals: read, sizeLimit } };
}

/**
 * @param {string} argument A record directory as the command line gives it.
 * @returns {ReadRecord | { problem: string }}
 */
function readRecord(argument) {
  const given = path.resolve(argument);
  /** @type {string} */
  let dir;
  try {
    dir = realpathSync(given);
  } catch {
    return { problem: `no record at ${given}` };
  }
  /** @type {string} */
  let text;
  try {
    text = readFileSync(path.join(dir, "meta.json"), "utf8");
  } catch {
    return { problem: `${dir} holds no meta.json: its build did not finish` };
  }
  const parsed = parseMeta(text);
  if ("problem" in parsed)
    return { problem: `${dir}/meta.json is not a record's: ${parsed.problem}` };
  /** @type {Record<string, string[]>} */
  const files = {};
  for (const portal of PORTALS) {
    const listed = listFiles(path.join(dir, portal), `${dir}/${portal}`);
    if ("problem" in listed) return listed;
    const counted = parsed.meta.portals[portal]?.files ?? 0;
    if (listed.files.length !== counted) {
      return {
        problem: `${dir}/${portal}: its meta.json counts ${String(counted)} files and the directory holds ${String(listed.files.length)}`,
      };
    }
    files[portal] = listed.files;
  }
  return { dir, meta: parsed.meta, files };
}

/**
 * @description The arrays a statement hands to Turbopack's runtime: the argument of each
 *   `(globalThis.TURBOPACK||…).push([…])` it holds, alone or in a comma expression.
 * @param {TypeScript} ts
 * @param {import("typescript").SourceFile} source
 * @param {import("typescript").Expression} expression
 * @returns {import("typescript").ArrayLiteralExpression[]}
 */
function pushedArrays(ts, source, expression) {
  if (ts.isBinaryExpression(expression)) {
    if (expression.operatorToken.kind !== ts.SyntaxKind.CommaToken) return [];
    return [
      ...pushedArrays(ts, source, expression.left),
      ...pushedArrays(ts, source, expression.right),
    ];
  }
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) {
    return [];
  }
  const [array, ...more] = expression.arguments;
  /** @type {import("typescript").Expression} */
  let target = expression.expression.expression;
  while (ts.isParenthesizedExpression(target)) target = target.expression;
  const runtime =
    expression.expression.name.text === "push" &&
    ts.isBinaryExpression(target) &&
    target.operatorToken.kind === ts.SyntaxKind.BarBarToken &&
    target.left.getText(source) === "globalThis.TURBOPACK";
  return runtime && more.length === 0 && array !== undefined && ts.isArrayLiteralExpression(array)
    ? [array]
    : [];
}

/**
 * @description Whether code inside `scope` sees `name` bound by `scope` itself: a parameter, or a
 *   declaration outside the functions nested in it.
 * @param {TypeScript} ts
 * @param {SyntaxNode} scope
 * @param {string} name
 * @returns {boolean}
 */
function binds(ts, scope, name) {
  let found = false;
  /** @param {SyntaxNode} node */
  const visit = (node) => {
    if (found) return;
    if (node !== scope && ts.isFunctionLike(node)) {
      found = ts.isFunctionDeclaration(node) && node.name?.text === name;
      return;
    }
    const { parent } = node;
    const declared =
      ts.isParameter(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isClassDeclaration(parent);
    if (ts.isIdentifier(node) && node.text === name && declared && parent.name === node) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(scope);
  return found;
}

/**
 * @description Reads the module ids of a script from its syntax: those its chunks declare, and
 *   those its factories name in the runtime's own calls on their first parameter or its runtime
 *   chunk names in `runtimeModuleIds`.
 * @param {string} text
 * @returns {{ declared: Site[], named: Site[] }} Nothing when the parser reads an error.
 */
function readModules(text) {
  const ts = typescript();
  const source = ts.createSourceFile(
    "chunk.js",
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS
  );
  // The parser's syntax errors, which its public typings leave out: without them nothing is read.
  const { parseDiagnostics } = /** @type {{ parseDiagnostics?: readonly unknown[] }} */ (
    /** @type {unknown} */ (source)
  );
  /** @type {Site[]} */
  const declared = [];
  /** @type {Site[]} */
  const named = [];
  if (parseDiagnostics === undefined || parseDiagnostics.length > 0) return { declared, named };
  /** @type {(node: SyntaxNode | undefined) => node is import("typescript").NumericLiteral} */
  const isId = (node) =>
    node !== undefined && ts.isNumericLiteral(node) && /^\d+$/.test(node.getText(source));
  /** @type {(node: SyntaxNode) => Site} */
  const site = (node) => ({
    start: node.getStart(source),
    end: node.end,
    kind: "module",
    value: node.getText(source),
  });
  /** @type {Array<import("typescript").ArrowFunction | import("typescript").FunctionExpression>} */
  const factories = [];
  for (const statement of source.statements) {
    if (!ts.isExpressionStatement(statement)) continue;
    for (const array of pushedArrays(ts, source, statement.expression)) {
      for (const element of array.elements.slice(1)) {
        if (isId(element)) declared.push(site(element));
        else if (ts.isArrowFunction(element) || ts.isFunctionExpression(element)) {
          factories.push(element);
        } else if (ts.isObjectLiteralExpression(element)) {
          for (const property of element.properties) {
            if (!ts.isPropertyAssignment(property)) continue;
            if (property.name.getText(source) !== "runtimeModuleIds") continue;
            if (!ts.isArrayLiteralExpression(property.initializer)) continue;
            named.push(...property.initializer.elements.filter(isId).map(site));
          }
        }
      }
    }
  }
  for (const factory of factories) {
    const [parameter] = factory.parameters;
    if (parameter === undefined || !ts.isIdentifier(parameter.name)) continue;
    const context = parameter.name.text;
    /** @type {Map<SyntaxNode, boolean>} */
    const rebinding = new Map();
    /** @type {(scope: SyntaxNode) => boolean} */
    const rebinds = (scope) => {
      const scoped =
        ts.isFunctionLike(scope) ||
        ts.isBlock(scope) ||
        ts.isCatchClause(scope) ||
        ts.isForStatement(scope) ||
        ts.isForInStatement(scope) ||
        ts.isForOfStatement(scope);
      if (!scoped || scope === factory.body) return false;
      const known = rebinding.get(scope) ?? binds(ts, scope, context);
      rebinding.set(scope, known);
      return known;
    };
    /** @type {(node: SyntaxNode) => boolean} */
    const isContext = (node) => {
      if (!ts.isIdentifier(node) || node.text !== context) return false;
      for (let scope = node.parent; scope !== factory; scope = scope.parent) {
        if (rebinds(scope)) return false;
      }
      return true;
    };
    /** @param {SyntaxNode} node */
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const [first, second, third] = node.arguments;
        const method = ts.isPropertyAccessExpression(callee) ? callee.name.text : "";
        const onContext = ts.isPropertyAccessExpression(callee) && isContext(callee.expression);
        if (onContext && CONTEXT_IMPORTS.includes(method) && second === undefined && isId(first)) {
          named.push(site(first));
        } else if (onContext && method === "s" && first !== undefined && third === undefined) {
          if (ts.isArrayLiteralExpression(first) && isId(second)) named.push(site(second));
        } else if (ts.isIdentifier(callee) && second === undefined && isId(first)) {
          if (loads(ts, node, callee.text, isContext)) named.push(site(first));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(factory.body);
  }
  return { declared, named };
}

/**
 * @description Whether a call `r(N)` is the module an async loader resolves once its chunks load:
 *   `t.v(r=>Promise.all(…).then(()=>r(N)))`, `t` the factory's own first parameter.
 * @param {TypeScript} ts
 * @param {import("typescript").CallExpression} call
 * @param {string} resolve The name `call` calls.
 * @param {(node: SyntaxNode) => boolean} isContext
 * @returns {boolean}
 */
function loads(ts, call, resolve, isContext) {
  const after = call.parent;
  if (!ts.isArrowFunction(after) || after.parameters.length > 0 || after.body !== call)
    return false;
  const then = after.parent;
  if (!ts.isCallExpression(then) || !ts.isPropertyAccessExpression(then.expression)) return false;
  const loader = then.parent;
  if (then.expression.name.text !== "then" || !ts.isArrowFunction(loader)) return false;
  const [parameter, ...others] = loader.parameters;
  const value = loader.parent;
  return (
    loader.body === then &&
    others.length === 0 &&
    parameter !== undefined &&
    ts.isIdentifier(parameter.name) &&
    parameter.name.text === resolve &&
    ts.isCallExpression(value) &&
    value.arguments.length === 1 &&
    ts.isPropertyAccessExpression(value.expression) &&
    value.expression.name.text === "v" &&
    isContext(value.expression.expression)
  );
}

/**
 * @param {RegExp} pattern
 * @param {string} text
 * @param {string} kind
 * @returns {Site[]} Each match of `pattern` in `text`, as a site of `kind`.
 */
const sitesOf = (pattern, text, kind) =>
  [...text.matchAll(pattern)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind,
    value: match[0],
  }));

/**
 * @description The files of one portal of a record, each keyed by its path, the directory named
 *   after the record's build id read as one when the other record holds no directory of that name,
 *   with the debug ids and the module ids of each script the mask reads.
 * @param {ReadRecord} own
 * @param {ReadRecord} other
 * @param {string} portal
 * @returns {Emitted[]}
 */
function emittedOf(own, other, portal) {
  const buildId = own.meta.portals[portal]?.buildId ?? "";
  const otherTop = new Set((other.files[portal] ?? []).map((file) => file.split("/")[0]));
  const remap = !otherTop.has(buildId);
  return (own.files[portal] ?? []).map((file) => {
    const bytes = readFileSync(path.join(own.dir, portal, file));
    /** @type {string | null} */
    let text = null;
    try {
      if (MASKED_EXTENSIONS.includes(path.extname(file))) text = UTF8.decode(bytes);
    } catch {
      text = null;
    }
    if (text?.includes("\u0000")) text = null;
    const modules =
      text !== null && file.endsWith(".js") ? readModules(text) : { declared: [], named: [] };
    return {
      path: file,
      key:
        remap && file.startsWith(`${buildId}/`)
          ? `${BUILD_ID_KEY}/${file.slice(buildId.length + 1)}`
          : file,
      bytes,
      text,
      ...modules,
      debugIds:
        text === null
          ? []
          : [
              ...sitesOf(DEBUG_ID_PROLOGUE, text, "debug id"),
              ...sitesOf(DEBUG_ID_COMMENT, text, "debug id"),
            ],
    };
  });
}

/**
 * @param {Emitted[]} files
 * @param {string} commit
 * @returns {Holds} What a record holds of each identifier the mask takes.
 */
const holdsOf = (files, commit) => ({
  ids: new Set(files.flatMap((file) => file.declared.map((site) => site.value))),
  debugIds: new Set(files.flatMap((file) => file.debugIds.map((site) => site.value))),
  names: new Set(files.map((file) => file.path)),
  commit,
});

/**
 * @description Masks what a file holds of the values its own record holds and the other does not.
 * @param {Emitted} file
 * @param {Holds} own
 * @param {Holds} other
 * @param {RegExp | null} names The paths only its own record holds, each where a name ends.
 * @returns {Masked} The digest of the masked text, or of the bytes when the mask reads no text,
 *   and each value masked, in order, with its kind.
 */
function maskOf(file, own, other, names) {
  /** @type {(tag: string, content: string | Buffer) => string} */
  const digest = (tag, content) => createHash("sha256").update(tag).update(content).digest("hex");
  const { text } = file;
  if (text === null) return { digest: digest("bytes\u0000", file.bytes), values: [] };
  /** @type {Site[]} */
  const releases = [];
  const release = `${RELEASE}${own.commit}"`;
  for (let at = text.indexOf(release); at >= 0; at = text.indexOf(release, at + 1)) {
    const start = at + RELEASE.length;
    releases.push({ start, end: start + own.commit.length, kind: "release", value: own.commit });
  }
  const sites = [
    ...file.declared.filter((site) => !other.ids.has(site.value)),
    ...file.named.filter((site) => own.ids.has(site.value) && !other.ids.has(site.value)),
    ...file.debugIds.filter((site) => !other.debugIds.has(site.value)),
    ...(names === null ? [] : sitesOf(names, text, "file")),
    ...(own.commit === other.commit ? [] : releases),
  ].sort((a, b) => a.start - b.start || b.end - a.end);
  let masked = "";
  let at = 0;
  /** @type {Array<[string, string]>} */
  const values = [];
  for (const { start, end, kind, value } of sites) {
    if (start < at) continue;
    masked += `${text.slice(at, start)}\u0000${kind}\u0000`;
    values.push([kind, value]);
    at = end;
  }
  return { digest: digest("masked\u0000", masked + text.slice(at)), values };
}

/**
 * @param {Set<string>} own
 * @param {Set<string>} other
 * @returns {RegExp | null} The exact paths `own` holds and `other` does not, each matched only
 *   where nothing that continues a name follows it or comes before it.
 */
function namePatternOf(own, other) {
  const names = [...own].filter((name) => !other.has(name));
  if (names.length === 0) return null;
  const escaped = names
    .sort((a, b) => b.length - a.length || (a < b ? -1 : 1))
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`(?<![\\w.-])(?:${escaped.join("|")})(?![\\w.-])`, "g");
}

/**
 * @param {Emitted} file
 * @returns {string}
 */
const sized = (file) => `${escapeControls(file.path)} (${String(file.bytes.length)} bytes)`;

/**
 * @description Compares one portal of two records.
 * @param {string} portal
 * @param {ReadRecord} baseRecord
 * @param {ReadRecord} tipRecord
 * @returns {{ lines: string[], counts: Record<string, number> }}
 */
function comparePortal(portal, baseRecord, tipRecord) {
  const base = emittedOf(baseRecord, tipRecord, portal);
  const tip = emittedOf(tipRecord, baseRecord, portal);
  const baseHolds = holdsOf(base, baseRecord.meta.commit);
  const tipHolds = holdsOf(tip, tipRecord.meta.commit);
  const baseNames = namePatternOf(baseHolds.names, tipHolds.names);
  const tipNames = namePatternOf(tipHolds.names, baseHolds.names);
  /** @type {Map<Emitted, Masked>} */
  const masks = new Map();
  for (const file of base) masks.set(file, maskOf(file, baseHolds, tipHolds, baseNames));
  for (const file of tip) masks.set(file, maskOf(file, tipHolds, baseHolds, tipNames));
  /** @type {(file: Emitted) => Masked} */
  const masked = (file) => masks.get(file) ?? { digest: "", values: [] };
  const tipByKey = new Map(tip.map((file) => [file.key, file]));
  /** @type {Array<[Emitted, Emitted]>} */
  const pairs = [];
  /** @type {Array<[Emitted, Emitted]>} */
  const changed = [];
  /** @type {Emitted[]} */
  const baseLeft = [];
  let identical = 0;
  for (const file of base) {
    const other = tipByKey.get(file.key);
    if (other === undefined) {
      baseLeft.push(file);
      continue;
    }
    tipByKey.delete(file.key);
    if (file.bytes.equals(other.bytes)) identical += 1;
    else if (masked(file).digest === masked(other).digest) pairs.push([file, other]);
    else changed.push([file, other]);
  }
  const tipLeft = [...tipByKey.values()];
  /** @type {Emitted[]} */
  const removed = [];
  for (const file of baseLeft) {
    const index = tipLeft.findIndex((other) => masked(other).digest === masked(file).digest);
    const [other] = index < 0 ? [] : tipLeft.splice(index, 1);
    if (other === undefined) removed.push(file);
    else pairs.push([file, other]);
  }
  // Each value a pair renames, as a key of its side and kind, with the value it becomes.
  /** @type {(from: Emitted, to: Emitted) => Array<[string, string]>} */
  const renamings = (from, to) => [
    ...masked(from).values.flatMap(([kind, before], index) => {
      const after = masked(to).values[index]?.[1] ?? "";
      return /** @type {Array<[string, string]>} */ ([
        [`${kind}\u0000base\u0000${before}`, after],
        [`${kind}\u0000tip\u0000${after}`, before],
      ]);
    }),
    ...(from.path === to.path
      ? []
      : /** @type {Array<[string, string]>} */ ([
          [`file\u0000base\u0000${from.path}`, to.path],
          [`file\u0000tip\u0000${to.path}`, from.path],
        ])),
  ];
  /** @type {Map<string, Set<string>>} */
  const counterparts = new Map();
  for (const [from, to] of pairs) {
    for (const [key, value] of renamings(from, to)) {
      counterparts.set(key, (counterparts.get(key) ?? new Set()).add(value));
    }
  }
  /** @type {Array<[Emitted, Emitted]>} */
  const identifiers = [];
  for (const [from, to] of pairs) {
    const one = renamings(from, to).every(([key]) => counterparts.get(key)?.size === 1);
    (one ? identifiers : changed).push([from, to]);
  }
  /** @type {(a: [Emitted, Emitted], b: [Emitted, Emitted]) => number} */
  const byBase = (a, b) => (a[0].path < b[0].path ? -1 : a[0].path > b[0].path ? 1 : 0);
  /** @type {(a: Emitted, b: Emitted) => number} */
  const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const counts = {
    identical,
    identifiers: identifiers.length,
    changed: changed.length,
    added: tipLeft.length,
    removed: removed.length,
  };
  const lines = [
    ...identifiers
      .sort(byBase)
      .map(([from, to]) => `${portal}\tidentifiers only\t${sized(from)} -> ${sized(to)}`),
    ...changed
      .sort(byBase)
      .map(([from, to]) => `${portal}\tchanged\t${sized(from)} -> ${sized(to)}`),
    ...tipLeft.sort(byPath).map((file) => `${portal}\tadded\t${sized(file)}`),
    ...removed.sort(byPath).map((file) => `${portal}\tremoved\t${sized(file)}`),
    `${portal}\t${String(identical)} identical, ${String(counts.identifiers)} identifiers only, ${String(counts.changed)} changed, ${String(counts.added)} added, ${String(counts.removed)} removed`,
  ];
  return { lines, counts };
}

/**
 * @param {string} baseArgument
 * @param {string} tipArgument
 * @returns {Outcome}
 */
function compare(baseArgument, tipArgument) {
  const base = readRecord(baseArgument);
  if ("problem" in base) return refuse(base.problem);
  const tip = readRecord(tipArgument);
  if ("problem" in tip) return refuse(tip.problem);
  if (base.dir === tip.dir) return refuse(`the same record is given twice: ${base.dir}`);
  if (base.meta.tree !== tip.meta.tree) {
    return refuse(
      `the records were made at two paths, ${base.meta.tree} and ${tip.meta.tree}: a build embeds values that depend on where its tree lives`
    );
  }
  const stdout = [
    `${PREFIX}base ${base.meta.commit} in ${escapeControls(base.dir)}`,
    `${PREFIX}tip ${tip.meta.commit} in ${escapeControls(tip.dir)}`,
  ];
  const totals = { identifiers: 0, changed: 0, added: 0, removed: 0 };
  for (const portal of PORTALS) {
    const baseId = base.meta.portals[portal]?.buildId ?? "";
    const tipId = tip.meta.portals[portal]?.buildId ?? "";
    if (baseId !== tipId) stdout.push(`${portal}\tbuild id directory\t${baseId} -> ${tipId}`);
    const { lines, counts } = comparePortal(portal, base, tip);
    stdout.push(...lines);
    totals.identifiers += counts.identifiers ?? 0;
    totals.changed += counts.changed ?? 0;
    totals.added += counts.added ?? 0;
    totals.removed += counts.removed ?? 0;
  }
  const tipFigures = new Map(tip.meta.sizeLimit.map((figure) => [figure.name, figure.size]));
  const names = [
    ...new Set([...base.meta.sizeLimit, ...tip.meta.sizeLimit].map((figure) => figure.name)),
  ];
  const baseFigures = new Map(base.meta.sizeLimit.map((figure) => [figure.name, figure.size]));
  let figuresDiffer = 0;
  for (const name of names) {
    const before = baseFigures.get(name);
    const after = tipFigures.get(name);
    const check = escapeControls(name);
    if (before === undefined || after === undefined) {
      figuresDiffer += 1;
      stdout.push(
        `size-limit\t${check}\t${String(before ?? "absent")} -> ${String(after ?? "absent")}`
      );
      continue;
    }
    if (before !== after) figuresDiffer += 1;
    const difference = after - before;
    stdout.push(
      `size-limit\t${check}\t${String(before)} -> ${String(after)} bytes (${difference > 0 ? "+" : ""}${String(difference)})`
    );
  }
  const differs =
    totals.identifiers + totals.changed + totals.added + totals.removed + figuresDiffer > 0;
  stdout.push(
    differs
      ? `${PREFIX}different: ${String(totals.identifiers)} identifiers only, ${String(totals.changed)} changed, ${String(totals.added)} added, ${String(totals.removed)} removed, ${String(figuresDiffer)} size-limit figures`
      : `${PREFIX}identical: every file of both portals and every size-limit figure`
  );
  return { exitCode: differs ? EXIT.DIFFERENT : EXIT.SAME, stdout, stderr: [] };
}

/**
 * @returns {NodeJS.ProcessEnv} The build's environment: `PATH`, `HOME` and the job's variables.
 */
function buildEnvironment() {
  const { PATH, HOME } = process.env;
  return {
    ...(PATH === undefined ? {} : { PATH }),
    ...(HOME === undefined ? {} : { HOME }),
    ...BUILD_VARIABLES,
  };
}

/**
 * @description Reads a regular file through one descriptor, so what is checked is what is read: a
 *   link is not followed, and a pipe does not hold the process.
 * @param {string} file
 * @returns {string} Its text, or the empty string when no regular file is there or it cannot be read.
 */
function textOfFile(file) {
  /** @type {number} */
  let descriptor;
  try {
    descriptor = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return "";
  }
  try {
    return fstatSync(descriptor).isFile() ? readFileSync(descriptor, "utf8") : "";
  } catch {
    return "";
  } finally {
    closeSync(descriptor);
  }
}

/**
 * @description Checks what the build of one portal left: a `static` directory reached through no
 *   link that holds files alone, at least one, and a `BUILD_ID` that holds a build id.
 * @param {string} root The checkout's real path.
 * @param {string} portal
 * @returns {{ files: string[], buildId: string } | { problem: string }}
 */
function emittedBy(root, portal) {
  const next = path.join(root, "apps", portal, ".next");
  const label = `apps/${portal}/.next/static`;
  const source = path.join(next, "static");
  try {
    if (realpathSync(source) !== source) return { problem: `${label} is reached through a link` };
  } catch {
    return { problem: `${label} is missing` };
  }
  const listed = listFiles(source, label);
  if ("problem" in listed) return listed;
  if (listed.files.length === 0) return { problem: `${label} holds no file` };
  const idFile = path.join(next, "BUILD_ID");
  const buildId = textOfFile(idFile).trim();
  if (!BUILD_ID.test(buildId))
    return { problem: `apps/${portal}/.next/BUILD_ID does not hold a build id` };
  return { files: listed.files, buildId };
}

/**
 * @description Builds both portals and records what they emit, as the file header says.
 * @param {string} target The record directory as the command line gives it.
 * @returns {Outcome}
 */
function record(target) {
  if (!path.isAbsolute(target)) {
    return refuse(`the record directory must be an absolute path: ${target}`);
  }
  const dir = path.resolve(target);
  const root = realpathSync(ROOT);
  const real = realOf(dir);
  if (real === root || real.startsWith(`${root}${path.sep}`)) {
    return refuse(`the record directory is inside the repository: ${dir}`);
  }
  try {
    const stats = lstatSync(dir);
    if (stats.isSymbolicLink()) return refuse(`the record directory is a symbolic link: ${dir}`);
    if (!stats.isDirectory()) return refuse(`the record directory is not a directory: ${dir}`);
    if (readdirSync(dir).length > 0) return refuse(`the record directory is not empty: ${dir}`);
  } catch (error) {
    const absent = error instanceof Error && "code" in error && error.code === "ENOENT";
    if (!absent) return refuse(`the record directory cannot be read: ${dir}`);
  }
  for (const portal of PORTALS) {
    for (const name of ENVIRONMENT_FILES) {
      const file = `apps/${portal}/${name}`;
      if (lstatSync(path.join(root, file), { throwIfNoEntry: false }) !== undefined) {
        return refuse(`${file} exists, and Next would load it into the build and the record`);
      }
    }
  }
  const before = git(STATUS);
  if ("failed" in before) return refuse(before.failed);
  if (before.ran.length > 0)
    return refuse(`the tree has uncommitted changes: ${firstOf(before.ran)}`);
  const head = git(["rev-parse", "--verify", "HEAD"]);
  const commit = "ran" in head ? (head.ran[0] ?? "") : "";
  if (!COMMIT.test(commit)) return refuse("git cannot name the commit HEAD points at");

  mkdirSync(dir, { recursive: true });
  const log = path.join(dir, "build.log");
  const environment = buildEnvironment();
  const descriptor = openSync(log, "wx");
  /** @type {Figure[] | null} */
  let figures = null;
  try {
    const variables = Object.entries(BUILD_VARIABLES).map(([name, value]) => `${name}=${value}`);
    writeSync(descriptor, `${PREFIX}pnpm ${BUILD.join(" ")}\n${PREFIX}${variables.join(" ")}\n`);
    const built = spawnSync("pnpm", [...BUILD], {
      cwd: root,
      env: environment,
      stdio: ["ignore", descriptor, descriptor],
    });
    if (built.error !== undefined || built.status !== 0) {
      return refuse(
        `the build ${built.status === null ? endOf(built) : `exited ${String(built.status)}`}; its output is in ${log}`
      );
    }
    writeSync(descriptor, `${PREFIX}pnpm ${SIZE_LIMIT.join(" ")}\n`);
    const measured = spawnSync("pnpm", [...SIZE_LIMIT], {
      cwd: root,
      env: environment,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      stdio: ["ignore", "pipe", descriptor],
    });
    if (measured.error === undefined && (measured.status === 0 || measured.status === 1)) {
      try {
        figures = figuresOf(JSON.parse(measured.stdout));
      } catch {
        figures = null;
      }
    }
    if (figures === null) {
      return refuse(`size-limit printed no figures (${endOf(measured)}); its output is in ${log}`);
    }
  } finally {
    closeSync(descriptor);
  }

  const after = git(STATUS);
  if ("failed" in after) return refuse(after.failed);
  if (after.ran.length > 0) return refuse(`the build changed the tree: ${firstOf(after.ran)}`);
  /** @type {Record<string, PortalMeta>} */
  const portals = {};
  /** @type {Record<string, string[]>} */
  const emitted = {};
  for (const portal of PORTALS) {
    const found = emittedBy(root, portal);
    if ("problem" in found) return refuse(found.problem);
    portals[portal] = { files: found.files.length, buildId: found.buildId };
    emitted[portal] = found.files;
  }
  for (const portal of PORTALS) {
    for (const file of emitted[portal] ?? []) {
      const destination = path.join(dir, portal, ...file.split("/"));
      mkdirSync(path.dirname(destination), { recursive: true });
      copyFileSync(
        path.join(root, "apps", portal, ".next", "static", ...file.split("/")),
        destination,
        constants.COPYFILE_EXCL
      );
    }
  }
  const meta = { version: 1, commit, tree: root, portals, sizeLimit: figures };
  writeFileSync(path.join(dir, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`, { flag: "wx" });
  const counted = PORTALS.map((portal) => `${portal} ${String(portals[portal]?.files ?? 0)} files`);
  return {
    exitCode: EXIT.SAME,
    stdout: [
      escapeControls(`${PREFIX}recorded ${commit} of ${root} in ${dir}: ${counted.join(", ")}`),
    ],
    stderr: [],
  };
}

/**
 * @param {readonly string[]} argv
 * @returns {Outcome}
 */
function main(argv) {
  const [mode, ...rest] = argv;
  const usage = (/** @type {string} */ problem) => ({
    exitCode: EXIT.REFUSED,
    stdout: [],
    stderr: [escapeControls(`${PREFIX}${problem}`), ...USAGE],
  });
  const given = rest.every((argument) => argument !== "");
  if (mode === undefined) return usage("a mode is required");
  if (mode === "--record") {
    const [target] = rest;
    if (rest.length !== 1 || target === undefined || !given) {
      return usage("--record takes one directory");
    }
    return record(target);
  }
  if (mode === "--compare") {
    const [base, tip] = rest;
    if (rest.length !== 2 || base === undefined || tip === undefined || !given) {
      return usage("--compare takes two record directories");
    }
    return compare(base, tip);
  }
  return usage(`unknown flag: ${mode}`);
}

if (isEntryPoint(import.meta.url)) {
  /** @type {Outcome} */
  let outcome;
  try {
    outcome = main(process.argv.slice(2));
  } catch (error) {
    // A run that fails on its own never exits 0 or 1: its caller reads those as a verdict.
    outcome = refuse(
      `the run failed, so nothing is judged: ${error instanceof Error ? error.message : String(error)}`
    );
  }
  process.stdout.write(outcome.stdout.map((line) => `${line}\n`).join(""));
  process.stderr.write(outcome.stderr.map((line) => `${line}\n`).join(""));
  process.exitCode = outcome.exitCode;
}
