// @ts-check
/**
 * @file no-runtime-error.js
 * @description ESLint rule `errors/no-runtime-error`: a failure carries a code of the central error
 *   registry, `packages/shared/src/error-registry/`, and is built by
 *   `RegisteredError.of(<TABLE>.<CODE>, params, { cause })`. A runtime error class constructed at
 *   a site carries a text written there and no registered code: a log can only record it as
 *   `INTERNAL_ERROR`, and no front can look it up.
 *
 *   What the rule reports, decided on the syntax tree, with no type information: a construction
 *   of a class of the `runtimeErrors` option, wherever its value goes (raised, rejected, returned
 *   by a factory, passed as a cause, nested in another construction):
 *   - `new C(…)`, with or without arguments;
 *   - `C(…)`, which builds the same error without `new`, an optional call included;
 *   - a tagged template, ``C`…` ``, which calls the class with the template's strings;
 *   where `C` is the bare name read through any TypeScript type wrapper, or the member `C` of
 *   `globalThis` (a key in brackets that the source fixes as a string included), the object read
 *   through type wrappers and optional chains. The bare name and `globalThis` are the runtime's
 *   only when the file declares no value of that name: a function, a class, a variable, a
 *   parameter or a value import does shadow it, so the two portals' `error.tsx`, which declare a
 *   component named `Error`, are not reported. An interface or a type alias, a type-only import,
 *   and an ambient declaration (`declare`) say nothing of the value that runs, and shadow nothing.
 *
 *   Not reported: the registry path, `Error.captureStackTrace` and every other member call that is
 *   not one of the shapes above, `instanceof`, every type position, a class that extends a
 *   runtime class (`errors/no-inline-error` reports one that extends `Error`) and its `super`
 *   call, and a name outside the option, however close (`FooError` is the other rule's).
 *
 *   Not seen: an alias of the class (`const E = Error; new E()`); `Reflect.construct`, and a call
 *   through `call`, `apply` or `bind`; the class read from an object other than `globalThis`
 *   (`window`, `self`, `global`, a module namespace), or under a key computed at run time; and a
 *   subclass of a runtime class built with `new` under a name that does not end in `Error`, which
 *   neither rule reports.
 *
 *   Options, one object: `runtimeErrors`, the classes whose construction is reported (the
 *   runtime's own by default, `../runtimeErrors.js`, the list `errors/no-inline-error` reads as no
 *   error class), replacing its default. The sites gate holds both rules to one value of it, so no
 *   construction is reported by both.
 * @layer infrastructure
 */
import { RUNTIME_ERROR_CLASSES } from "../runtimeErrors.js";

/** The global object, the one object the rule reads a runtime class from. */
const GLOBAL_OBJECT = "globalThis";

/** The registry's directory and its path, as the message writes them. */
const REGISTRY_DIRECTORY = "packages/shared/src/error-registry/";
const REGISTRY_CALL = "RegisteredError.of(<TABLE>.<CODE>, params, { cause })";

/** TypeScript expressions that change the type of the expression they wrap and not its value. */
const TYPE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);

/**
 * @typedef {{ type: string, [key: string]: unknown }} AstNode
 */

/**
 * @typedef {object} RuleOptions
 * @property {readonly string[]} runtimeErrors The classes whose construction is reported.
 */

/**
 * @param {unknown} value
 * @returns {value is AstNode}
 */
function isNode(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (/** @type {{ type?: unknown }} */ (value).type) === "string"
  );
}

/**
 * @param {unknown} expression An expression.
 * @returns {AstNode | null} The expression its type wrappers and optional chains hold.
 */
function unwrap(expression) {
  let current = expression;
  while (
    isNode(current) &&
    (TYPE_WRAPPERS.has(current.type) || current.type === "ChainExpression")
  ) {
    current = current.expression;
  }
  return isNode(current) ? current : null;
}

/**
 * @param {AstNode} member A `MemberExpression`.
 * @returns {string | null} The name of the property it reads, when the source fixes it: an
 *   identifier not computed, a string literal, or a template literal with no expression.
 */
function memberName(member) {
  const key = member.property;
  if (!isNode(key)) return null;
  if (member.computed !== true) return key.type === "Identifier" ? String(key.name) : null;
  if (key.type === "Literal") return typeof key.value === "string" ? key.value : null;
  if (key.type !== "TemplateLiteral" || !Array.isArray(key.expressions)) return null;
  const [quasi] = Array.isArray(key.quasis) ? key.quasis : [];
  if (key.expressions.length > 0 || !isNode(quasi)) return null;
  const cooked = /** @type {{ cooked?: unknown }} */ (quasi.value).cooked;
  return typeof cooked === "string" ? cooked : null;
}

/**
 * @param {import("eslint").Scope.Definition} definition A definition of the variable a value
 *   reference resolves to. `@typescript-eslint/scope-manager` resolves no value reference to an
 *   interface or a type alias, so such a name never reaches here.
 * @returns {boolean} Whether it gives the name a value that runs in place of the runtime's: not a
 *   type-only import, and not an ambient (`declare`) declaration.
 */
function bindsValue(definition) {
  const node = /** @type {AstNode} */ (/** @type {unknown} */ (definition.node));
  const parent = isNode(definition.parent) ? definition.parent : null;
  if (node.declare === true || parent?.declare === true) return false;
  if (definition.type !== "ImportBinding") return true;
  return node.importKind !== "type" && parent?.importKind !== "type";
}

/** @type {import("eslint").Rule.RuleModule} */
const rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow constructing a runtime error class instead of a registered failure",
    },
    schema: [
      {
        type: "object",
        properties: {
          runtimeErrors: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
    defaultOptions: [{ runtimeErrors: RUNTIME_ERROR_CLASSES }],
    messages: {
      construction:
        "`{{name}}` is a runtime error class constructed at this site: its text is written here " +
        "and it carries no registered code, so neither a log nor a front can look its failure " +
        `up. Build the failure from the central registry, \`${REGISTRY_DIRECTORY}\`, with ` +
        `\`${REGISTRY_CALL}\` (\`UseCaseError.of\` in the core).`,
    },
  },
  create(context) {
    const [options] = /** @type {[RuleOptions]} */ (context.options);
    const runtimeErrors = new Set(options.runtimeErrors);

    /**
     * Every reference of the file, by the identifier it reads.
     * @type {Map<unknown, import("eslint").Scope.Reference>}
     */
    const references = new Map();
    for (const scope of context.sourceCode.scopeManager?.scopes ?? []) {
      for (const reference of scope.references) references.set(reference.identifier, reference);
    }

    /**
     * @param {AstNode} identifier An identifier read as a value.
     * @returns {boolean} Whether it reads the runtime's global: no value declaration of the file
     *   binds it. An identifier with no reference is read as the global, so a gap of the scope
     *   analysis reports rather than hides.
     */
    function readsGlobal(identifier) {
      const variable = references.get(identifier)?.resolved ?? null;
      return variable === null || !variable.defs.some(bindsValue);
    }

    /**
     * @param {unknown} callee What a `new`, a call or a tagged template invokes.
     * @returns {string | null} The runtime class it constructs, or null when it is none.
     */
    function constructedClass(callee) {
      const node = unwrap(callee);
      if (node?.type === "Identifier") {
        const name = String(node.name);
        return runtimeErrors.has(name) && readsGlobal(node) ? name : null;
      }
      if (node?.type !== "MemberExpression") return null;
      const name = memberName(node);
      const object = unwrap(node.object);
      const onGlobal =
        object?.type === "Identifier" && object.name === GLOBAL_OBJECT && readsGlobal(object);
      return name !== null && runtimeErrors.has(name) && onGlobal ? name : null;
    }

    /**
     * @param {import("eslint").Rule.Node} node The construction.
     * @param {unknown} callee What it invokes.
     */
    function check(node, callee) {
      const name = constructedClass(callee);
      if (name !== null) context.report({ node, messageId: "construction", data: { name } });
    }

    return {
      NewExpression(node) {
        check(node, node.callee);
      },
      CallExpression(node) {
        check(node, node.callee);
      },
      TaggedTemplateExpression(node) {
        check(node, node.tag);
      },
    };
  },
};

export default rule;
