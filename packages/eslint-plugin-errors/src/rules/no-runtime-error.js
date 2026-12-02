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
 *   where `C` is the bare name, or the member `C` of `globalThis` (a key in brackets that the
 *   source fixes as a string included). The callee, and the object of that member read, are each
 *   read through type wrappers and optional chains, both branches of a conditional, both sides of
 *   a logical expression (`??`, `||`, `&&`), the last item of a sequence and the argument of an
 *   `await`, nested in any order; the object is `globalThis` itself or the member `globalThis` of
 *   it. So `new (flag ? Error : TypeError)(…)`, `new (C ?? Error)(…)`, `new (0, Error)(…)`,
 *   `new (await Error)(…)` and `new (0, globalThis).Error(…)` are seen. A construction is reported
 *   once, under the first runtime class among its choices in source order; a choice of classes
 *   none of which is a runtime class is not reported. The bare name and `globalThis` are the
 *   runtime's only when the file declares no value of that name: a function, a class, a variable, a
 *   parameter or a value import does shadow it, so the two portals' `error.tsx`, which declare a
 *   component named `Error`, are not reported. An interface or a type alias, a type-only import,
 *   and an ambient declaration (`declare`) say nothing of the value that runs, and shadow nothing.
 *
 *   Not reported: the registry path, `Error.captureStackTrace` and every other member call that is
 *   not one of the shapes above, `instanceof`, every type position, a class that extends a
 *   runtime class (`errors/no-inline-error` reports one that extends `Error`) and its `super`
 *   call, and a name outside the option, however close (`FooError` is the other rule's).
 *
 *   Not seen, by construction: the rule reads only the forms named above, so any other expression
 *   that computes the class, or `globalThis`, at run time is not seen. The ones known: an alias or
 *   any other binding of the class or of `globalThis` (a variable, a parameter's default, a
 *   destructuring); an assignment written inside the callee; an element of an array or of an
 *   object; a function's result (`Reflect.construct`, `Reflect.get`, `Object.getPrototypeOf`,
 *   `Object(…)`, `eval`, a dynamic `import`, a call through `call`, `apply` or `bind`); a member
 *   read on the class itself (`Error.prototype.constructor`); a `yield`; a JSX element named like
 *   the class, which the renderer calls; the class read from an object other than `globalThis`
 *   (`window`, `self`, `global`, a module namespace) or under a key computed at run time; and a
 *   subclass of a runtime class, declared or a class expression, built under a name that does not
 *   end in `Error`, which neither rule reports.
 *
 *   Options, one object: `runtimeErrors`, the classes whose construction is reported (the
 *   runtime's own by default, `../runtimeErrors.js`, the list `errors/no-inline-error` reads as no
 *   error class), replacing its default. The sites gate holds both rules to one value of it, so no
 *   construction is reported by both.
 * @layer infrastructure
 */
import { RUNTIME_ERROR_CLASSES } from "../runtimeErrors.js";
import { isNode, propertyName, unwrapValue } from "../syntax.js";

/** @typedef {import("../syntax.js").AstNode} AstNode */

/** The global object, the one object the rule reads a runtime class from. */
const GLOBAL_OBJECT = "globalThis";

/** The registry's directory and its path, as the message writes them. */
const REGISTRY_DIRECTORY = "packages/shared/src/error-registry/";
const REGISTRY_CALL = "RegisteredError.of(<TABLE>.<CODE>, params, { cause })";

/**
 * @typedef {object} RuleOptions
 * @property {readonly string[]} runtimeErrors The classes whose construction is reported.
 */

/**
 * @param {unknown} expression A callee, or the object of a member read.
 * @returns {AstNode[]} Every expression it may evaluate to, in source order: read through type
 *   wrappers and optional chains, both branches of a conditional, both sides of a logical
 *   expression (`??`, `||`, `&&`), the last item of a sequence and the argument of an `await`,
 *   which yields that value when it is no promise, nested in any order.
 */
function choicesOf(expression) {
  const node = unwrapValue(expression);
  if (node === null) return [];
  if (node.type === "ConditionalExpression") {
    return [...choicesOf(node.consequent), ...choicesOf(node.alternate)];
  }
  if (node.type === "LogicalExpression") return [...choicesOf(node.left), ...choicesOf(node.right)];
  if (node.type === "SequenceExpression" && Array.isArray(node.expressions)) {
    return choicesOf(node.expressions.at(-1));
  }
  if (node.type === "AwaitExpression") return choicesOf(node.argument);
  return [node];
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
     * @param {AstNode} choice One expression a callee may evaluate to.
     * @returns {string | null} The runtime class it names, or null when it names none.
     */
    function runtimeClassOf(choice) {
      if (choice.type === "Identifier") {
        const name = String(choice.name);
        return runtimeErrors.has(name) && readsGlobal(choice) ? name : null;
      }
      if (choice.type !== "MemberExpression") return null;
      const name = propertyName(choice);
      if (name === null || !runtimeErrors.has(name)) return null;
      return choicesOf(choice.object).some(isGlobalObject) ? name : null;
    }

    /**
     * @param {AstNode} choice One expression the object of a member read may evaluate to.
     * @returns {boolean} Whether it is the runtime's global object: the name `globalThis` the file
     *   does not bind, or the member `globalThis` read on one, at any depth.
     */
    function isGlobalObject(choice) {
      if (choice.type === "Identifier") {
        return choice.name === GLOBAL_OBJECT && readsGlobal(choice);
      }
      return (
        choice.type === "MemberExpression" &&
        propertyName(choice) === GLOBAL_OBJECT &&
        choicesOf(choice.object).some(isGlobalObject)
      );
    }

    /**
     * @param {unknown} callee What a `new`, a call or a tagged template invokes.
     * @returns {string | null} The first runtime class, in source order, among what the callee
     *   may evaluate to, or null when it may evaluate to none: one name for one construction,
     *   however many of its choices are runtime classes.
     */
    function constructedClass(callee) {
      for (const choice of choicesOf(callee)) {
        const name = runtimeClassOf(choice);
        if (name !== null) return name;
      }
      return null;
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
