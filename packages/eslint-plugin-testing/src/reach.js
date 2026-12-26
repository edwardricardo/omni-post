// @ts-check
/**
 * @file reach.js
 * @description `reachOf(file)`: for each test block, whether anything it runs can depend on code
 *   outside the test file. A block that reaches nothing asserts on its own data: no defect of the
 *   code it is named for turns it red. Syntactic only: the tree is `ts.createSourceFile`'s, and no
 *   type checker, module or file is read.
 *
 *   HOW IT READS. A name is reached when the code under test can decide what it holds. The first
 *   ones are the value imports of every module but the runners, `node:assert` and Node's pure
 *   modules (`INERT_MODULES`), `import(…)`, `import.meta`, `vi.importActual` and `vi.importMock`, and
 *   every name the file does not declare that is no built-in of the language (`INERT_GLOBALS`):
 *   `fetch`, `document`, `process`. From them the read closes over the file by regions, which
 *   together hold all of it: a test block's callback, a statement that registers no test or hook,
 *   and, of what does register one, the parts around it: the head of a loop, the parameters of a
 *   function, a hook. A region that names anything reached reaches every name it holds, and what
 *   built each of those: the code may call a double the region gave it, and a branch or a `catch`
 *   may be taken for what the code did. A function the region only calls is not itself reached, and
 *   what its body writes is.
 *
 *   A block is reached when its call or its callback names anything reached. The names it declares
 *   are its own, by scope; what one block writes to a variable of the file is seen by the others.
 *
 *   IT ERRS TOWARD REACHED. Names declared outside a block are matched by their text, so two of one
 *   text are read as one, and any mention counts, so a block that calls the code and asserts on
 *   something else is reached. So is every block of a file that imports a module for its effects
 *   alone, or vitest's `chai`, which takes plugins; a block with a type assertion (`expectTypeOf`,
 *   `assertType`), which the type checker answers for; one that counts the timers left running,
 *   compares with a file by its path or reads a `.constructor`; and one whose callback is passed by
 *   name.
 *
 *   WHAT IT DOES NOT SEE. A matcher, a serializer or a change to a built-in object installed by a
 *   setup file of the runner's configuration, which the test file does not name; and a clock or a
 *   built-in the code changes with no name of the file in between. A block that rests on one of
 *   those alone reads as reaching nothing.
 *
 *   WHAT IT DOES NOT TELL APART. A block whose subject is a function the test file itself holds, or
 *   the engine, reaches nothing either: that function belongs in a module the test imports, and the
 *   engine is not this repository's to test. `ok`, `err`, `isOk` and `isErr` of `@shared/types`
 *   reach nothing: a double that wraps its own literal in a `Result` is still a double.
 * @layer infrastructure
 */
import ts from "typescript";
import { expectPath } from "./assertions.js";

/**
 * @typedef {import("./blocks.js").FileBlocks} FileBlocks
 * @typedef {import("./blocks.js").LeafBlock} LeafBlock
 *
 * @typedef {object} Names What the names of a file stand for, before the closure.
 * @property {Set<string>} runner The local names of the runner's calls.
 * @property {Set<string>} asserts The local names of the assertions.
 * @property {Set<string>} mocks The local names of the runner's mock objects.
 * @property {Set<string>} imported The names imported from the code or from what may meet it.
 */

/** Modules through which a test reaches nothing: the runners, the asserts and pure Node modules. */
export const INERT_MODULES = Object.freeze(
  new Set(
    [
      "vitest",
      "node:test",
      "test",
      ...["assert", "assert/strict", "crypto", "events", "path", "perf_hooks", "timers"],
      ...["timers/promises", "url", "util"],
    ].flatMap((name) =>
      name.startsWith("node:") || name === "vitest" ? [name] : [name, `node:${name}`]
    )
  )
);

/** The built-in names of the language and of Node that hold nothing of the code under test. */
const INERT_GLOBALS = Object.freeze(
  new Set(
    (
      "undefined NaN Infinity Object Array String Number Boolean Symbol BigInt Math Date JSON Intl " +
      "RegExp Map Set WeakMap WeakSet WeakRef Promise Proxy Iterator Error TypeError RangeError " +
      "SyntaxError ReferenceError URIError EvalError AggregateError DOMException ArrayBuffer " +
      "SharedArrayBuffer DataView Atomics Int8Array Uint8Array Uint8ClampedArray Int16Array " +
      "Uint16Array Int32Array Uint32Array Float32Array Float64Array BigInt64Array BigUint64Array " +
      "parseInt parseFloat isNaN isFinite encodeURIComponent decodeURIComponent encodeURI " +
      "decodeURI Buffer URL URLSearchParams TextEncoder TextDecoder structuredClone atob btoa " +
      "setTimeout clearTimeout setInterval clearInterval setImmediate clearImmediate " +
      "queueMicrotask AbortController AbortSignal performance crypto Headers Request Response " +
      "FormData Blob File ReadableStream WritableStream TransformStream"
    ).split(" ")
  )
);

/** The key of an `import(…)` or an `import.meta`, which no identifier can spell. */
const IMPORT_KEY = "import()";

/** The `Result` helpers of the shared kernel, which only wrap the value they are given. */
const RESULT_HELPERS = new Set(["ok", "err", "isOk", "isErr"]);
const RESULT_MODULE = "@shared/types";

/** What the runners export that registers a test or a hook. */
const REGISTERING = Object.freeze([
  ...["describe", "it", "test", "suite", "bench", "before", "after"],
  ...["beforeEach", "afterEach", "beforeAll", "afterAll", "aroundEach", "aroundAll"],
  ...["onTestFinished", "onTestFailed"],
]);

/** The members of `vi` that load a module by its path. */
const LOADERS = new Set(["importActual", "importMock"]);

/** The members of `expect` through which the code can answer for every assertion of a file. */
const EXTENDING = new Set(["extend", "addSnapshotSerializer", "addEqualityTesters"]);

/** The members of `vi` and `mock` that hand what they are given to the modules under test. */
const HANDING_OVER = new Set(
  "mock doMock hoisted stubGlobal stubEnv spyOn method getter setter module property".split(" ")
);

const TYPE_ASSERTIONS = new Set(["expectTypeOf", "assertType"]);

/**
 * Members that meet something no name of the file carries: the timers the code left running, a file
 * a matcher reads by its path, and the constructor that compiles a string.
 */
const HIDDEN_WAYS = new Set([
  "getTimerCount",
  "toMatchFileSnapshot",
  "fileSnapshot",
  "constructor",
]);

/**
 * @param {ts.Node} node
 * @returns {boolean} Whether the node is a type, which no run reads. The class a class extends and
 *   a function given its type arguments (`make<string>`) are written as type nodes and are values.
 */
function isTypeOnly(node) {
  if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return true;
  if (!ts.isTypeNode(node)) return false;
  if (!ts.isExpressionWithTypeArguments(node)) return true;
  const { parent } = node;
  return ts.isHeritageClause(parent) && parent.token !== ts.SyntaxKind.ExtendsKeyword;
}

/**
 * @description Visits every identifier a node reads or writes as a value: no type, no property
 *   name, no key of an object literal.
 * @param {ts.Node} root
 * @param {(node: ts.Node, called: boolean) => void} each Given the identifier (or the `import`
 *   keyword) and whether it is written as the callee of a call or a `new`.
 */
function eachName(root, each) {
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (isTypeOnly(node)) return;
    if (ts.isIdentifier(node) || node.kind === ts.SyntaxKind.ImportKeyword) {
      const { parent } = node;
      const called =
        (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node;
      each(node, called);
      return;
    }
    if (ts.isMetaProperty(node)) {
      if (node.keywordToken === ts.SyntaxKind.ImportKeyword) each(node, false);
      return;
    }
    if (ts.isPropertyAccessExpression(node)) {
      if (LOADERS.has(node.name.text)) each(node, false);
      return visit(node.expression);
    }
    if (ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) {
      if (ts.isComputedPropertyName(node.name)) visit(node.name.expression);
      if (node.initializer !== undefined) visit(node.initializer);
      return;
    }
    if (ts.isMethodDeclaration(node) || ts.isAccessor(node)) {
      if (ts.isComputedPropertyName(node.name)) visit(node.name.expression);
      node.parameters.forEach(visit);
      if (node.body !== undefined) visit(node.body);
      return;
    }
    if (ts.isBindingElement(node)) {
      visit(node.name);
      if (node.initializer !== undefined) visit(node.initializer);
      return;
    }
    if (ts.isJsxAttribute(node)) {
      if (node.initializer !== undefined) visit(node.initializer);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
}

/**
 * @param {ts.BindingName} name
 * @returns {ts.Identifier[]} The identifiers a binding declares, destructured or not.
 */
function boundBy(name) {
  if (ts.isIdentifier(name)) return [name];
  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : boundBy(element.name)
  );
}

/**
 * @param {ts.Expression | undefined} value
 * @returns {boolean} Whether the value is a primitive literal, casts aside: nothing can change it.
 */
function isPrimitive(value) {
  if (value === undefined) return false;
  if (ts.isAsExpression(value) || ts.isSatisfiesExpression(value)) {
    return isPrimitive(value.expression);
  }
  if (ts.isParenthesizedExpression(value)) return isPrimitive(value.expression);
  if (ts.isPrefixUnaryExpression(value)) return ts.isNumericLiteral(value.operand);
  return (
    ts.isStringLiteralLike(value) ||
    ts.isNumericLiteral(value) ||
    ts.isBigIntLiteral(value) ||
    value.kind === ts.SyntaxKind.TrueKeyword ||
    value.kind === ts.SyntaxKind.FalseKeyword ||
    value.kind === ts.SyntaxKind.NullKeyword
  );
}

/**
 * @param {ts.Expression} callee
 * @returns {{ owner: string | null, member: string | null }} The identifier a callee starts at and
 *   its first member: `it.each(rows)` gives `it` and `each`.
 */
function calleeOf(callee) {
  /** @type {ts.Node} */
  let node = callee;
  /** @type {string | null} */
  let member = null;
  while (
    ts.isPropertyAccessExpression(node) ||
    ts.isCallExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isParenthesizedExpression(node)
  ) {
    if (ts.isPropertyAccessExpression(node)) member = node.name.text;
    node = ts.isTaggedTemplateExpression(node) ? node.tag : node.expression;
  }
  return { owner: ts.isIdentifier(node) ? node.text : null, member };
}

/**
 * @param {ts.Node} node
 * @returns {ts.Identifier[]} The names a node declares: a binding, a parameter, a function, a class
 *   or an enum. A `declare`d one is somebody else's.
 */
function declaredBy(node) {
  if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
    const statement = ts.isVariableDeclaration(node) ? node.parent.parent : null;
    const ambient =
      statement !== null &&
      ts.isVariableStatement(statement) &&
      statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword);
    return ambient === true ? [] : boundBy(node.name);
  }
  const named =
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isClassExpression(node) ||
    ts.isEnumDeclaration(node);
  return named && node.name !== undefined ? [node.name] : [];
}

/**
 * @param {FileBlocks} file
 * @returns {Names}
 */
function namesOf({ bindings, sourceFile }) {
  /** @type {Set<string>} */
  const declared = new Set();
  /** @param {ts.Node} node */
  const declare = (node) => {
    declaredBy(node).forEach((name) => declared.add(name.text));
    ts.forEachChild(node, declare);
  };
  declare(sourceFile);
  const runner = new Set(REGISTERING);
  const asserts = new Set(["expect", "assert"]);
  const mocks = new Set(["vi", "vitest"]);
  /** @type {Set<string>} */
  const imported = new Set();
  // A runner's name the file declares for itself is the file's own.
  for (const name of declared) [runner, asserts, mocks].forEach((names) => names.delete(name));
  for (const { local, imported: name, from } of bindings) {
    [runner, asserts, mocks].forEach((names) => names.delete(local));
    if (from === RESULT_MODULE && RESULT_HELPERS.has(name)) continue;
    // node:test's `run` runs other test files.
    if (!INERT_MODULES.has(from) || name === "run") imported.add(local);
    else if (/^(?:node:)?assert(?:\/strict)?$/.test(from) || name === "expect") asserts.add(local);
    else if (name === "vi" || name === "vitest" || name === "mock") mocks.add(local);
    else if (REGISTERING.includes(name) || (from !== "vitest" && name === "default")) {
      runner.add(local);
    } else if (from === "vitest") imported.add(local);
  }
  return { runner, asserts, mocks, imported };
}

/**
 * @param {ts.Node} node
 * @returns {ts.Node} The node whose code sees what `node` declares: the function for a parameter
 *   and for its own name, the nearest function for a `var`, else the nearest block, loop or clause.
 */
function scopeOf(node) {
  if (ts.isParameter(node)) return node.parent;
  if (ts.isFunctionExpression(node) || ts.isClassExpression(node)) return node;
  const hoisted =
    ts.isVariableDeclaration(node) &&
    ts.isVariableDeclarationList(node.parent) &&
    (node.parent.flags & ts.NodeFlags.BlockScoped) === 0;
  let at = node.parent;
  while (at.parent !== undefined && !ts.isFunctionLike(at)) {
    const opens =
      ts.isBlock(at) ||
      ts.isCaseBlock(at) ||
      ts.isCatchClause(at) ||
      ts.isForStatement(at) ||
      ts.isForOfStatement(at) ||
      ts.isForInStatement(at);
    if (opens && !hoisted) return at;
    at = at.parent;
  }
  return at;
}

/**
 * @description Reads the scopes of a file. A name declared inside a test block has a key of its own
 *   where that declaration is seen, so what one block calls `result` is not what another does, and
 *   a parameter of the same name inside the block hides nothing outside itself. Every other name
 *   keeps its text.
 * @param {FileBlocks} file
 * @returns {{ keyOf: (node: ts.Node) => string, isDeclared: (name: ts.Identifier) => boolean }} The
 *   key of a name, and whether the file declares or imports it where it is written.
 */
function scopesOf({ sourceFile, blocks, bindings }) {
  const callbacks = new Map(blocks.map(({ callback }, index) => [callback, index]));
  const imports = new Set(bindings.map(({ local }) => local));
  /** @type {Map<ts.Node, Set<string>>} */
  const scopes = new Map();
  /** @param {ts.Node} node */
  const visit = (node) => {
    for (const name of declaredBy(node)) {
      const scope = scopeOf(node);
      scopes.set(scope, (scopes.get(scope) ?? new Set()).add(name.text));
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return {
    keyOf: (node) => {
      if (!ts.isIdentifier(node)) return IMPORT_KEY;
      let own = false;
      for (let at = /** @type {ts.Node} */ (node); at !== undefined; at = at.parent) {
        own ||= scopes.get(at)?.has(node.text) === true;
        const index = callbacks.get(/** @type {any} */ (at));
        if (index !== undefined) return own ? `${index}:${node.text}` : node.text;
      }
      return node.text;
    },
    isDeclared: (name) => {
      for (let at = /** @type {ts.Node} */ (name); at !== undefined; at = at.parent) {
        if (scopes.get(at)?.has(name.text) === true) return true;
      }
      return imports.has(name.text);
    },
  };
}

/**
 * @param {ts.SourceFile} sourceFile
 * @param {(node: ts.Node) => string} keyOf
 * @returns {{ sources: Map<string, ts.Node[]>, fixed: Set<string> }} What each name of the file is
 *   declared or assigned from, and the names of the constants that hold a primitive literal.
 */
function declarationsOf(sourceFile, keyOf) {
  /** @type {Map<string, ts.Node[]>} */
  const sources = new Map();
  /** @type {Map<string, boolean>} */
  const constants = new Map();
  /** @param {string} key @param {ts.Node} from */
  const source = (key, from) => sources.set(key, [...(sources.get(key) ?? []), from]);
  /** @param {ts.Node} node */
  const visit = (node) => {
    // Names are matched by their text, so one that is declared twice is fixed when both are.
    for (const name of declaredBy(node)) {
      const constant =
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        (node.parent.flags & ts.NodeFlags.Const) !== 0 &&
        isPrimitive(node.initializer);
      const key = keyOf(name);
      constants.set(key, constant && constants.get(key) !== false);
    }
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      const { initializer } = node;
      boundBy(node.name).forEach((name) => source(keyOf(name), initializer));
    }
    if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name) {
      source(keyOf(node.name), node);
    }
    if (isAssignment(node)) eachName(node.left, (name) => source(keyOf(name), node.right));
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  const fixed = [...constants].filter(([, constant]) => constant).map(([key]) => key);
  return { sources, fixed: new Set(fixed) };
}

/**
 * @param {ts.Node} node
 * @returns {node is ts.BinaryExpression} Whether the node assigns, compound assignments included.
 */
function isAssignment(node) {
  return (
    ts.isBinaryExpression(node) &&
    node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  );
}

/**
 * @typedef {object} Region Parts of a file read together: one that names anything reached reaches
 *   every name of the others.
 * @property {ts.Node[]} parts
 * @property {ts.FunctionLikeDeclaration[]} given The functions a registration is given, whose
 *   parameters hold what its other parts give: the rows of a table, the fixtures of a runner.
 */

/**
 * @description Cuts a file into regions that together hold all of it but its imports.
 * @param {FileBlocks} file
 * @param {ReadonlySet<string>} runner
 * @returns {Region[]}
 */
function regionsOf({ sourceFile, blocks }, runner) {
  const callbacks = new Set(blocks.map(({ callback }) => callback));
  /** @type {Region[]} */
  const regions = [];
  /** @param {ts.Node} node @returns {true | undefined} */
  const registers = (node) => {
    if (ts.isCallExpression(node) && runner.has(calleeOf(node.expression).owner ?? "")) return true;
    return ts.forEachChild(node, registers);
  };
  /** @param {ts.Node} node */
  const cut = (node) => {
    // An import runs nothing of its own: `namesOf` reads what it names.
    if (ts.isImportDeclaration(node)) return;
    if (callbacks.has(/** @type {any} */ (node)) || registers(node) !== true) {
      regions.push({ parts: [node], given: [] });
      return;
    }
    if (ts.isSourceFile(node) || ts.isBlock(node) || ts.isCaseBlock(node)) {
      ts.forEachChild(node, cut);
      return;
    }
    /** @type {Region} */
    const around = { parts: [], given: [] };
    ts.forEachChild(node, (child) => {
      const callback = callbacks.has(/** @type {any} */ (child));
      if (ts.isFunctionLike(child)) {
        around.given.push(/** @type {ts.FunctionLikeDeclaration} */ (child));
      }
      // `describe.each(rows)` is a call of the runner too, and its rows are the outer call's.
      const callee =
        ts.isCallExpression(node) &&
        child === node.expression &&
        runner.has(calleeOf(node.expression).owner ?? "");
      if (!callee && (callback || registers(child) === true)) cut(child);
      else around.parts.push(child);
    });
    // The name of a runner extended with the code holds what its initializer does.
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      around.parts.push(node.initializer);
    }
    regions.push(around);
  };
  cut(sourceFile);
  return regions;
}

/**
 * @description Closes the read over the file, region by region, until nothing changes.
 * @param {FileBlocks} file
 * @returns {(node: ts.Node) => boolean} Whether a node names anything reached.
 */
function closureOf(file) {
  const { sourceFile } = file;
  const { runner, asserts, mocks, imported } = namesOf(file);
  const { keyOf, isDeclared } = scopesOf(file);
  const { sources, fixed } = declarationsOf(sourceFile, keyOf);
  const regions = regionsOf(file, runner);
  const never = new Set([...runner, ...asserts, ...mocks]);
  const reached = new Set([...imported, IMPORT_KEY]);
  /** @type {Set<string | ts.Node>} */
  const handed = new Set();
  let changed = true;

  /** @param {string} key */
  const reach = (key) => {
    if (reached.has(key) || fixed.has(key) || never.has(key)) return;
    reached.add(key);
    changed = true;
  };
  /**
   * Whether the code can decide what a name holds: it is reached, nobody declares it and it is no
   * built-in, or it is a mock object passed on whole, whose loaders the read cannot follow.
   * @type {(name: ts.Node) => boolean}
   */
  const isNameReached = (name) => {
    if (reached.has(keyOf(name))) return true;
    if (!ts.isIdentifier(name)) return false;
    const { text, parent } = name;
    if (mocks.has(text)) return !ts.isPropertyAccessExpression(parent);
    return !never.has(text) && !INERT_GLOBALS.has(text) && !isDeclared(name);
  };
  /** @type {(node: ts.Node) => boolean} */
  const isReached = (node) => {
    let found = false;
    eachName(node, (name) => {
      found ||= isNameReached(name);
    });
    return found;
  };
  /** @param {ts.Node} node */
  const reachParameters = (node) => {
    if (ts.isParameter(node)) boundBy(node.name).forEach((name) => reach(keyOf(name)));
    ts.forEachChild(node, reachParameters);
  };
  /**
   * What reached code is handed: each name, what built it, and what its functions are given. A
   * function called to build the value is not reached by it; what its body uses is.
   * @param {ts.Node} node
   */
  const hand = (node) => {
    if (handed.has(node)) return;
    handed.add(node);
    changed = true;
    reachParameters(node);
    eachName(node, (name, called) => {
      const key = keyOf(name);
      if (fixed.has(key) || never.has(key)) return;
      if (!called || !sources.has(key)) reach(key);
      (sources.get(key) ?? []).forEach(hand);
    });
  };
  /** @param {ts.Node} node */
  const readMembers = (node) => {
    if (ts.isCallExpression(node)) {
      const { owner, member } = calleeOf(node.expression);
      if (owner !== null && member !== null) {
        if (mocks.has(owner) && HANDING_OVER.has(member)) node.arguments.forEach(hand);
        if (asserts.has(owner) && EXTENDING.has(member) && node.arguments.some(isReached)) {
          never.delete(owner);
          reach(owner);
        }
      }
    }
    ts.forEachChild(node, readMembers);
  };
  while (changed) {
    changed = false;
    readMembers(sourceFile);
    for (const { parts, given } of regions) {
      if (!parts.some(isReached)) continue;
      parts.forEach(hand);
      given
        .flatMap(({ parameters }) => [...parameters])
        .flatMap((parameter) => boundBy(parameter.name))
        .forEach((name) => reach(keyOf(name)));
    }
  }
  return isReached;
}

/**
 * @param {ts.Node} root
 * @returns {boolean} Whether the node holds a type assertion, which the type checker answers for,
 *   or a member of `HIDDEN_WAYS`.
 */
function assertsElsewhere(root) {
  /** @param {ts.Node} node @returns {true | undefined} */
  const visit = (node) => {
    if (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) {
      const path = expectPath(node.expression);
      const { owner } = calleeOf(node.expression);
      if (TYPE_ASSERTIONS.has(path ?? "") || TYPE_ASSERTIONS.has(owner ?? "")) return true;
    }
    if (ts.isPropertyAccessExpression(node) && HIDDEN_WAYS.has(node.name.text)) return true;
    return ts.forEachChild(node, visit);
  };
  return visit(root) === true;
}

/**
 * @description Says of each block of a file whether it reaches anything outside the test file.
 * @param {FileBlocks} file What `discoverBlocks` returns.
 * @returns {Map<LeafBlock, boolean>} `true` for a block that reaches something, or that this read
 *   does not judge: an import for its effects alone, of vitest's `chai` or by `import … = require(…)`, no
 *   callback written in place, a type assertion, or a member of `HIDDEN_WAYS`.
 */
export function reachOf(file) {
  const forEffects = file.sourceFile.statements.some(
    (statement) =>
      ts.isImportEqualsDeclaration(statement) ||
      (ts.isImportDeclaration(statement) && statement.importClause === undefined)
  );
  const plugged = file.bindings.some(
    ({ from, imported }) => from === "vitest" && imported === "chai"
  );
  if (forEffects || plugged) return new Map(file.blocks.map((block) => [block, true]));
  const isReached = closureOf(file);
  return new Map(
    file.blocks.map((block) => [
      block,
      block.callback === null ||
        assertsElsewhere(block.callback.body) ||
        isReached(block.call.expression) ||
        isReached(block.callback),
    ])
  );
}
