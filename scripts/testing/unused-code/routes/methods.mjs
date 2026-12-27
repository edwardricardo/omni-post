// @ts-check
/**
 * @file methods.mjs
 * @description Reads the HTTP methods a call may use from its arguments: the `method` of an options
 *   object, in full, in shorthand or through the options a helper received. A place that could carry
 *   a method nobody can read makes the method unknown, never GET.
 * @layer infrastructure
 */
import ts from "typescript";
import { foldFirst, foldMember } from "./folding.mjs";
import { HOLE, UNKNOWN_METHOD, unique } from "./pattern.mjs";
import { calleeName, memberOf, verbOfCall } from "./syntax.mjs";

/** @typedef {import("./parameters.mjs").Reading} Reading */
/** @typedef {import("./parameters.mjs").Environment} Environment */
/** @typedef {ts.CallExpression | ts.NewExpression} Call */
/** @typedef {ReadonlyMap<ts.Symbol, ts.Expression | undefined>} GivenArguments What a call gave each
 *    parameter of a helper: the argument, the default, or undefined for one left out. */

/** @type {readonly string[]} */
const UNKNOWN = [UNKNOWN_METHOD];
/** What asks with GET when its call names no method. */
const GET_BY_DEFAULT = new Set(["fetch", "Request", "EventSource", "WebSocket"]);
/** Bodies a request sends: none of them carries its method. */
const BODY_TYPE = /^(FormData|URLSearchParams|Blob|File)$/;
const VALUE_TYPE = ts.TypeFlags.StringLike | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike;

/**
 * @description Whether the methods of a call were all read.
 * @param {readonly string[]} methods - The methods.
 * @returns {boolean} False when any of them may be any method.
 */
export const areKnown = (methods) => !methods.includes(UNKNOWN_METHOD);

/**
 * @description The methods an options object names.
 * @param {Reading} reading - The reading.
 * @param {ts.Node | undefined} object - What may be an options object.
 * @param {Environment} [environment] - What a call binds.
 * @returns {readonly string[] | undefined} The methods, unknown when the `method` is there and
 *   cannot be read; undefined when the object names none.
 */
function methodsOfObject(reading, object, environment) {
  const member = memberOf(object, "method");
  if (!member) return undefined;
  const values = foldMember(reading, member, environment);
  if (!values?.length || values.some((value) => value.includes(HOLE))) return UNKNOWN;
  return unique(values.map((value) => value.toUpperCase()));
}

/**
 * @description The methods the first argument that names any gives a call.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The call.
 * @param {Environment} [environment] - What a call binds.
 * @returns {readonly string[] | undefined} The methods; undefined when no argument names one.
 */
export function methodsOfArguments(reading, call, environment) {
  for (const argument of call.arguments ?? []) {
    const methods = methodsOfObject(reading, argument, environment);
    if (methods) return methods;
  }
  return undefined;
}

/**
 * @description Whether an argument may carry a method where nothing can read it: a variable, a call
 *   or an object with a spread.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} argument - The argument.
 * @returns {boolean} True when it hides what it carries.
 */
function hidesMethod(reading, argument) {
  if (ts.isObjectLiteralExpression(argument))
    return argument.properties.some(ts.isSpreadAssignment);
  if (ts.isArrowFunction(argument) || ts.isFunctionExpression(argument)) return false;
  const type = reading.checker.getTypeAtLocation(argument);
  if (type.flags & VALUE_TYPE || BODY_TYPE.test(reading.checker.typeToString(type))) return false;
  return foldFirst(reading, argument) === undefined;
}

/**
 * @description Whether any argument of a call but the one that carries the path may hide a method.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The call.
 * @param {number} pathPosition - The position of the argument that carries the path.
 * @returns {boolean} True when the method cannot be told.
 */
export const mayHideMethod = (reading, call, pathPosition) =>
  (call.arguments ?? []).some(
    (argument, position) => position !== pathPosition && hidesMethod(reading, argument)
  );

/**
 * @description The methods of a request a helper makes with the options it received.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The request, in the helper's body.
 * @param {number} pathPosition - The position of the argument that carries the path.
 * @param {GivenArguments} given - What the helper's caller gave.
 * @param {Environment} environment - The values that caller binds.
 * @returns {readonly string[] | undefined} The methods; undefined when the options name none.
 */
function methodsOfOptions(reading, call, pathPosition, given, environment) {
  /** @type {readonly string[] | undefined} */
  let methods;
  for (const [position, argument] of (call.arguments ?? []).entries()) {
    if (position === pathPosition) continue;
    if (!ts.isObjectLiteralExpression(argument)) {
      if (hidesMethod(reading, argument)) return UNKNOWN;
      continue;
    }
    for (const { expression } of argument.properties.filter(ts.isSpreadAssignment)) {
      const symbol = ts.isIdentifier(expression)
        ? reading.checker.getSymbolAtLocation(expression)
        : undefined;
      if (!symbol || !given.has(symbol)) return UNKNOWN;
      const options = given.get(symbol);
      if (options === undefined) continue;
      if (
        !ts.isObjectLiteralExpression(options) ||
        options.properties.some(ts.isSpreadAssignment)
      ) {
        return UNKNOWN;
      }
      methods = methodsOfObject(reading, options, environment) ?? methods;
    }
  }
  return methods;
}

/**
 * @description The methods of a request a helper makes: those its own arguments name, those of the
 *   options it received, or GET for what asks with GET by default.
 * @param {Reading} reading - The reading.
 * @param {Call} call - The request, in the helper's body.
 * @param {number} pathPosition - The position of the argument that carries the path.
 * @param {GivenArguments} given - What the helper's caller gave.
 * @param {Environment} environment - The values that caller binds.
 * @returns {readonly string[]} The methods.
 */
export const methodsOfRequest = (reading, call, pathPosition, given, environment) =>
  methodsOfArguments(reading, call, environment) ??
  methodsOfOptions(reading, call, pathPosition, given, environment) ??
  (GET_BY_DEFAULT.has(calleeName(call)) ? ["GET"] : UNKNOWN);

/**
 * @description The methods of the calls that take an address a helper builds: the address as an
 *   argument, or the variable it initializes. Each call gives its own methods and never those of
 *   another call of the same body, so a helper that fetches its address and posts an audit row
 *   elsewhere asks with GET.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} address - The address the helper builds.
 * @param {ts.Node} body - The helper's body.
 * @param {GivenArguments} given - What the helper's caller gave.
 * @param {Environment} environment - The values that caller binds.
 * @returns {readonly string[]} The methods, unknown when no call of the body takes the address.
 */
export function methodsOfAddress(reading, address, body, given, environment) {
  const methods = callsTaking(reading, address, body).flatMap(({ call, position }) => {
    const verb = position === 0 && ts.isCallExpression(call) ? verbOfCall(call) : undefined;
    return verb ? [verb] : methodsOfRequest(reading, call, position, given, environment);
  });
  return methods.length > 0 ? unique(methods) : UNKNOWN;
}

/**
 * @param {Reading} reading
 * @param {ts.Expression} address
 * @param {ts.Node} body
 * @returns {{ call: Call, position: number }[]}
 */
function callsTaking({ checker }, address, body) {
  /** @type {ts.Node} */
  let value = address;
  while (ts.isParenthesizedExpression(value.parent) || ts.isAsExpression(value.parent)) {
    value = value.parent;
  }
  const { parent } = value;
  if (isCall(parent)) {
    const position = parent.arguments?.findIndex((argument) => argument === value) ?? -1;
    if (position >= 0) return [{ call: parent, position }];
  }
  if (!ts.isVariableDeclaration(parent) || !ts.isIdentifier(parent.name)) return [];
  const variable = checker.getSymbolAtLocation(parent.name);
  /** @type {{ call: Call, position: number }[]} */
  const takers = [];
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (isCall(node)) {
      for (const [position, argument] of (node.arguments ?? []).entries()) {
        if (ts.isIdentifier(argument) && checker.getSymbolAtLocation(argument) === variable) {
          takers.push({ call: node, position });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return takers;
}

/**
 * @param {ts.Node} node
 * @returns {node is Call}
 */
const isCall = (node) => ts.isCallExpression(node) || ts.isNewExpression(node);
