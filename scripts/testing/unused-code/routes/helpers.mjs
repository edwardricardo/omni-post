// @ts-check
/**
 * @file helpers.mjs
 * @description Follows a path handed to a helper of the repository into the helper's body, with the
 *   helper's parameters bound to the call's arguments, down to the address it builds and the
 *   request that takes it: `request(BASE, "/x")` asks for what `${baseUrl}${endpoint}` gives. It
 *   also tells a helper's own template from a call, because a parameter glued to text supplies a
 *   piece of path that only the helper's callers know.
 * @layer infrastructure
 */
import ts from "typescript";
import { foldAll, foldFirst, foldProperty } from "./folding.mjs";
import {
  areKnown,
  mayHideMethod,
  methodsOfAddress,
  methodsOfArguments,
  methodsOfRequest,
} from "./methods.mjs";
import { boundOfArgument, propertyReference, readsBound, readsParameter } from "./parameters.mjs";
import { HOLE, UNKNOWN_METHOD } from "./pattern.mjs";
import {
  boundPropertyName,
  isStringExpression,
  isSum,
  memberName,
  referencedSymbol,
} from "./syntax.mjs";

/** @typedef {import("./parameters.mjs").Reading} Reading */
/** @typedef {import("./parameters.mjs").Environment} Environment */
/** @typedef {import("./parameters.mjs").Bound} Bound */
/** @typedef {import("./methods.mjs").Call} Call */

/**
 * @typedef {object} HandedPath A path as one call hands it to a helper.
 * @property {Call} call - The call.
 * @property {number} position - The argument that carries the path.
 * @property {string} [property] - The property of that argument, when the path is one of them.
 * @property {string} path - One value of the path.
 */

/**
 * @typedef {object} BuiltRequest What a helper asks for.
 * @property {readonly string[]} paths - The addresses it builds.
 * @property {readonly string[]} methods - The methods it may ask with.
 */

/** How many calls lead from the first helper to the last one read. */
const MAX_HELPER_DEPTH = 3;
const VALUE_TYPE = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike;

/**
 * @description Whether an expression is the address template of a helper: a parameter that follows
 *   text which ends no segment is a piece of path. After a slash it is a segment's value, and in
 *   the query string, or when it is a number, it is a value too.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} expression - The expression.
 * @returns {boolean} True when only the helper's callers know the path.
 */
export function isHelperTemplate(reading, expression) {
  if (ts.isParenthesizedExpression(expression) || ts.isAsExpression(expression)) {
    return isHelperTemplate(reading, expression.expression);
  }
  if (isSum(expression)) {
    if (!readsParameter(reading, expression.right))
      return isHelperTemplate(reading, expression.left);
    const before = foldFirst(reading, expression.left, 1);
    return before === undefined || endsInsideSegment(before);
  }
  if (!ts.isTemplateExpression(expression)) return false;
  let before = expression.head.text;
  for (const { expression: piece, literal } of expression.templateSpans) {
    const isValue = Boolean(reading.checker.getTypeAtLocation(piece).flags & VALUE_TYPE);
    if (readsParameter(reading, piece) && endsInsideSegment(before) && !isValue) return true;
    before += (foldFirst(reading, piece, 1) ?? HOLE) + literal.text;
  }
  return false;
}

/**
 * @param {string} text
 * @returns {boolean}
 */
const endsInsideSegment = (text) => !text.endsWith("/") && !text.includes("?");

/**
 * @description What a helper asks for when a call hands it a path.
 * @param {Reading} reading - The reading.
 * @param {HandedPath} handed - The path and the call that hands it.
 * @param {Environment} [outer] - What the call around binds, when it is itself inside a helper.
 * @param {number} [depth] - How many helpers led here.
 * @returns {BuiltRequest | undefined} The request; undefined when the callee is no helper that
 *   builds an address from that argument.
 */
export function requestThroughHelper(reading, handed, outer, depth = 0) {
  if (depth > MAX_HELPER_DEPTH) return undefined;
  const helper = helperOfCall(reading, handed.call);
  if (!helper) return undefined;
  const bound = boundOfArgument(reading, helper, handed.position, handed.property);
  if (!bound) return undefined;
  const { path } = handed;
  const { environment, given } = bindArguments(reading, helper, handed.call, outer);
  environment.set(bound, [path]);

  /**
   * @param {ts.Node} node
   * @returns {BuiltRequest | undefined}
   */
  const builtAddress = (node) => {
    if (!isStringExpression(reading.checker, node)) return undefined;
    if (!contains(node, (inner) => readsBound(reading, inner, bound))) return undefined;
    const paths = foldAll(reading, node, environment);
    if (!paths || (paths.length === 1 && paths[0] === path)) return undefined;
    const methods = methodsOfAddress(reading, node, helper.body, given, environment);
    return { paths, methods };
  };

  /**
   * @param {ts.Node} node
   * @returns {BuiltRequest | undefined}
   */
  const handedOn = (node) => {
    if (!ts.isCallExpression(node)) return undefined;
    const slot = slotOf(reading, node, bound);
    if (!slot) return undefined;
    const { position, property } = slot;
    if (
      property === undefined &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "fetch"
    ) {
      const methods = methodsOfRequest(reading, node, position, given, environment);
      return { paths: [path], methods };
    }
    const next = { call: node, position, path, ...(property !== undefined && { property }) };
    const request = requestThroughHelper(reading, next, environment, depth + 1);
    if (!request) return undefined;
    const named = methodsOfArguments(reading, node, environment);
    if (named) return { paths: request.paths, methods: named };
    return mayHideMethod(reading, node, position)
      ? { paths: request.paths, methods: [UNKNOWN_METHOD] }
      : request;
  };

  /**
   * @param {ts.Node} node
   * @returns {BuiltRequest | undefined}
   */
  const visit = (node) => builtAddress(node) ?? handedOn(node) ?? ts.forEachChild(node, visit);
  return visit(helper.body);
}

/**
 * @description The methods of a call that hands a path to a helper, from what the call itself names
 *   and what the helper asks with.
 * @param {Reading} reading - The reading.
 * @param {HandedPath} handed - The path and the call that hands it.
 * @param {BuiltRequest | undefined} request - What the helper asks for.
 * @param {boolean} [hidden] - Whether the argument that carries the path may hide a method.
 * @returns {readonly string[] | undefined} The methods; undefined when neither names any.
 */
export function methodsThroughHelper(reading, { call, position }, request, hidden = false) {
  const named = methodsOfArguments(reading, call);
  if (named) return named;
  if (hidden || mayHideMethod(reading, call, position)) return [UNKNOWN_METHOD];
  return request && areKnown(request.methods) ? request.methods : undefined;
}

/**
 * @typedef {(ts.FunctionDeclaration | ts.MethodDeclaration | ts.FunctionExpression
 *   | ts.ArrowFunction) & { body: ts.ConciseBody }} Helper
 */

/**
 * @param {Reading} reading
 * @param {Call} call
 * @returns {Helper | undefined} The function of the repository a call runs, when it has a body.
 */
function helperOfCall({ checker, repositoryFiles }, call) {
  const symbol = referencedSymbol(checker, call.expression);
  const declaration = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
  if (!declaration) return undefined;
  const isHolder =
    ts.isVariableDeclaration(declaration) ||
    ts.isPropertyAssignment(declaration) ||
    ts.isPropertyDeclaration(declaration);
  const callee = (isHolder && declaration.initializer) || declaration;
  return isHelper(callee) && repositoryFiles.has(callee.getSourceFile()) ? callee : undefined;
}

/**
 * @param {ts.Node} node
 * @returns {node is Helper}
 */
const isHelper = (node) =>
  (ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node)) &&
  node.body !== undefined;

/**
 * @description Binds what a call gives to what the helper's body names.
 * @param {Reading} reading - The reading.
 * @param {Helper} helper - The helper.
 * @param {Call} call - The call.
 * @param {Environment | undefined} outer - What the call around binds.
 * @returns {{ environment: Map<Bound, readonly string[]>, given: Map<ts.Symbol, ts.Expression |
 *   undefined> }} The values of each parameter, a hole for one nothing reads, and its argument.
 */
function bindArguments(reading, helper, call, outer) {
  const { checker } = reading;
  /** @type {Map<Bound, readonly string[]>} */
  const environment = new Map();
  /** @type {Map<ts.Symbol, ts.Expression | undefined>} */
  const given = new Map();
  for (const [position, { name, initializer }] of helper.parameters.entries()) {
    const argument = call.arguments?.[position];
    if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name);
      if (!symbol) continue;
      given.set(symbol, argument ?? initializer);
      const values = argument
        ? foldAll(reading, argument, outer)
        : initializer && foldAll(reading, initializer);
      environment.set(symbol, values ?? [HOLE]);
      for (const property of memberNames(argument)) {
        const reference = propertyReference(reading, symbol, property);
        environment.set(reference, foldProperty(reading, argument, property, outer) ?? [HOLE]);
      }
    } else if (ts.isObjectBindingPattern(name)) {
      for (const element of name.elements) {
        const property = boundPropertyName(element);
        const symbol = ts.isIdentifier(element.name) && checker.getSymbolAtLocation(element.name);
        if (!symbol || property === undefined) continue;
        const values =
          foldProperty(reading, argument, property, outer) ??
          (element.initializer && foldAll(reading, element.initializer));
        environment.set(symbol, values ?? [HOLE]);
      }
    }
  }
  return { environment, given };
}

/**
 * @param {ts.Expression | undefined} argument
 * @returns {string[]} The names an object literal gives; none for anything else.
 */
const memberNames = (argument) =>
  argument && ts.isObjectLiteralExpression(argument)
    ? argument.properties.flatMap((member) => memberName(member) ?? [])
    : [];

/**
 * @description Where a call takes what stands for a parameter: alone, or as one property of an
 *   object argument.
 * @param {Reading} reading - The reading.
 * @param {ts.CallExpression} call - The call.
 * @param {Bound} bound - What stands for the parameter.
 * @returns {{ position: number, property?: string } | undefined} The place; undefined when the call
 *   does not take it.
 */
function slotOf(reading, call, bound) {
  for (const [position, argument] of call.arguments.entries()) {
    if (readsBound(reading, argument, bound)) return { position };
    if (!ts.isObjectLiteralExpression(argument)) continue;
    const member = argument.properties.find((candidate) => givesBound(reading, candidate, bound));
    const property = member && memberName(member);
    if (property !== undefined) return { position, property };
  }
  return undefined;
}

/**
 * @param {Reading} reading
 * @param {ts.ObjectLiteralElementLike} member
 * @param {Bound} bound
 * @returns {boolean}
 */
function givesBound(reading, member, bound) {
  if (ts.isShorthandPropertyAssignment(member)) {
    return reading.checker.getShorthandAssignmentValueSymbol(member) === bound;
  }
  return ts.isPropertyAssignment(member) && readsBound(reading, member.initializer, bound);
}

/**
 * @param {ts.Node} node
 * @param {(node: ts.Node) => boolean} test
 * @returns {boolean} Whether the node or any node under it passes the test.
 */
const contains = (node, test) =>
  test(node) || ts.forEachChild(node, (child) => contains(child, test) || undefined) === true;
