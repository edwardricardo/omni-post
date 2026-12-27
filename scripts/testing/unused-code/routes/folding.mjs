// @ts-check
/**
 * @file folding.mjs
 * @description Reads the values a string expression can take without running it: through constants,
 *   conditionals, sums, templates, unions of string literals, reassigned variables, and the values
 *   a call binds to the parameters of the helper being read. A piece it cannot read is a hole.
 * @layer infrastructure
 */
import ts from "typescript";
import { readPropertyReference } from "./parameters.mjs";
import { HOLE, MAX_ALTERNATIVES, joinAlternatives, unique } from "./pattern.mjs";
import { isSum, isVariable, memberName, referencedSymbol } from "./syntax.mjs";

/** @typedef {import("./parameters.mjs").Reading} Reading */
/** @typedef {import("./parameters.mjs").Environment} Environment */
/** @typedef {readonly string[] | undefined} Values The values read; undefined when nothing was. */

/** How many references a value is followed through, which also ends a value defined by itself. */
const MAX_DEPTH = 6;
/** The largest union whose values are listed; a longer one is an unread piece. */
const MAX_UNION = 8;

/**
 * @description The texts a type allows: one string literal or a short union of them.
 * @param {ts.Type} type - The type.
 * @returns {Values} The texts.
 */
function textsOfType(type) {
  if (type.isStringLiteral()) return [type.value];
  if (!type.isUnion() || type.types.length > MAX_UNION) return undefined;
  const texts = type.types.flatMap((member) => (member.isStringLiteral() ? [member.value] : []));
  return texts.length === type.types.length ? texts : undefined;
}

/**
 * @description The values of a string expression.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} expression - The expression.
 * @param {Environment} [environment] - What a call binds to the parameters in reach.
 * @param {number} [depth] - How many references led here.
 * @returns {Values} Each value it can take; undefined when no piece of it could be read.
 */
export function foldAll(reading, expression, environment, depth = 0) {
  if (depth > MAX_DEPTH) return undefined;
  if (ts.isStringLiteralLike(expression)) return [expression.text];
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAsExpression(expression) ||
    ts.isNonNullExpression(expression) ||
    ts.isSatisfiesExpression(expression)
  ) {
    return foldAll(reading, expression.expression, environment, depth);
  }
  if (ts.isTemplateExpression(expression)) {
    return foldTemplate(reading, expression, environment, depth);
  }
  if (ts.isConditionalExpression(expression)) {
    const { whenTrue, whenFalse } = expression;
    const sides = foldPair(reading, whenTrue, whenFalse, environment, depth);
    return sides && unique(sides.flat()).slice(0, MAX_ALTERNATIVES);
  }
  if (isSum(expression)) {
    const sides = foldPair(reading, expression.left, expression.right, environment, depth);
    return sides && (joinAlternatives(...sides) ?? [HOLE]);
  }
  if (
    ts.isIdentifier(expression) ||
    ts.isPropertyAccessExpression(expression) ||
    ts.isElementAccessExpression(expression)
  ) {
    return foldReference(reading, expression, environment, depth);
  }
  return undefined;
}

/**
 * @description The first value of a string expression, for a place that takes one value.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} expression - The expression.
 * @param {number} [depth] - How many references led here.
 * @returns {string | undefined} The value.
 */
export const foldFirst = (reading, expression, depth) =>
  foldAll(reading, expression, undefined, depth)?.[0];

/**
 * @description The values of two expressions that make one, a hole for the side nothing reads.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} first - One side.
 * @param {ts.Expression} second - The other side.
 * @param {Environment | undefined} environment - What a call binds.
 * @param {number} depth - How many references led here.
 * @returns {[readonly string[], readonly string[]] | undefined} Undefined when neither side is read.
 */
function foldPair(reading, first, second, environment, depth) {
  const left = foldAll(reading, first, environment, depth + 1);
  const right = foldAll(reading, second, environment, depth + 1);
  return left || right ? [left ?? [HOLE], right ?? [HOLE]] : undefined;
}

/**
 * @param {Reading} reading
 * @param {ts.TemplateExpression} template
 * @param {Environment | undefined} environment
 * @param {number} depth
 * @returns {string[]}
 */
function foldTemplate(reading, template, environment, depth) {
  let values = [template.head.text];
  for (const { expression, literal } of template.templateSpans) {
    const pieces = foldAll(reading, expression, environment, depth + 1) ?? [HOLE];
    const joined = joinAlternatives(
      values,
      pieces.map((piece) => piece + literal.text)
    );
    values = joined ?? values.map((value) => value + HOLE + literal.text);
  }
  return unique(values);
}

/**
 * @description The values of a name. What a call binds comes first, then what the type allows, then
 *   what the declaration gives.
 * @param {Reading} reading - The reading.
 * @param {ts.Identifier | ts.PropertyAccessExpression | ts.ElementAccessExpression} reference - The name.
 * @param {Environment | undefined} environment - What a call binds.
 * @param {number} depth - How many references led here.
 * @returns {Values} The values.
 */
function foldReference(reading, reference, environment, depth) {
  const { checker } = reading;
  const bound = ts.isIdentifier(reference)
    ? checker.getSymbolAtLocation(reference)
    : readPropertyReference(reading, reference);
  const given = bound && environment?.get(bound);
  if (given) return given;
  const texts = textsOfType(checker.getTypeAtLocation(reference));
  if (texts) return texts;

  // The key of `paths["status"]` is what carries the symbol of the property it names.
  const named = ts.isElementAccessExpression(reference) ? reference.argumentExpression : reference;
  const symbol = referencedSymbol(checker, named);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || !declaration) return undefined;
  if (isVariable(declaration, false) && ts.isIdentifier(declaration.name)) {
    return foldReassigned(reading, declaration, symbol, depth);
  }
  if (!isVariable(declaration, true) && !ts.isPropertyAssignment(declaration)) return undefined;
  return declaration.initializer && foldAll(reading, declaration.initializer, undefined, depth + 1);
}

/**
 * @description The values of a variable that can change: its first one and each one its function
 *   assigns, so that `let url = "/a"; if (x) url = "/b"` names both paths.
 * @param {Reading} reading - The reading.
 * @param {ts.VariableDeclaration} declaration - The variable.
 * @param {ts.Symbol} symbol - Its symbol.
 * @param {number} depth - How many references led here.
 * @returns {Values} The values; undefined when none could be read.
 */
function foldReassigned(reading, declaration, symbol, depth) {
  const { initializer } = declaration;
  const first = initializer && foldAll(reading, initializer, undefined, depth + 1);
  /** @type {string[]} */
  let values = initializer ? [...(first ?? [HOLE])] : [];
  let isRead = first !== undefined;
  /** @param {ts.Node} node */
  const visit = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      reading.checker.getSymbolAtLocation(node.left) === symbol
    ) {
      const assigned = foldAll(reading, node.right, undefined, depth + 1);
      values = values.concat(afterAssignment(values, node.operatorToken.kind, assigned));
      isRead ||= assigned !== undefined;
    }
    ts.forEachChild(node, visit);
  };
  visit(enclosingFunction(declaration));
  return isRead ? unique(values).slice(0, MAX_ALTERNATIVES) : undefined;
}

/**
 * @param {readonly string[]} values The values before the assignment.
 * @param {ts.SyntaxKind} operator
 * @param {Values} assigned
 * @returns {readonly string[]} The values it adds.
 */
function afterAssignment(values, operator, assigned) {
  const right = assigned ?? [HOLE];
  if (operator === ts.SyntaxKind.EqualsToken) return right;
  if (operator !== ts.SyntaxKind.PlusEqualsToken) return [HOLE];
  return joinAlternatives(values.length > 0 ? values : [HOLE], right) ?? [HOLE];
}

/**
 * @param {ts.Node} node
 * @returns {ts.Node} The function around the node, or its file.
 */
function enclosingFunction(node) {
  let scope = node.parent;
  while (!ts.isFunctionLike(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
  return scope;
}

/**
 * @description The values an object literal gives one of its members, in full or in shorthand.
 * @param {Reading} reading - The reading.
 * @param {ts.ObjectLiteralElementLike} member - The member.
 * @param {Environment} [environment] - What a call binds.
 * @returns {Values} The values; undefined for a method, a spread or an unread value.
 */
export function foldMember(reading, member, environment) {
  if (ts.isPropertyAssignment(member)) return foldAll(reading, member.initializer, environment);
  if (!ts.isShorthandPropertyAssignment(member)) return undefined;
  const { checker } = reading;
  const symbol = checker.getShorthandAssignmentValueSymbol(member);
  const given = symbol && environment?.get(symbol);
  if (given) return given;
  const declaration = symbol?.valueDeclaration;
  return isVariable(declaration, true) && declaration.initializer
    ? foldAll(reading, declaration.initializer, environment, 1)
    : textsOfType(checker.getTypeAtLocation(member.name));
}

/**
 * @description The values an object literal gives a property.
 * @param {Reading} reading - The reading.
 * @param {ts.Node | undefined} object - What may be an object literal.
 * @param {string} property - The property's name.
 * @param {Environment} [environment] - What a call binds.
 * @returns {Values} The values.
 */
export function foldProperty(reading, object, property, environment) {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  const member = object.properties.find(
    (candidate) =>
      memberName(candidate) === property &&
      (ts.isPropertyAssignment(candidate) || ts.isShorthandPropertyAssignment(candidate))
  );
  return member && foldMember(reading, member, environment);
}
