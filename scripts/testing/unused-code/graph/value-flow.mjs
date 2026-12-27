// @ts-check
/**
 * @file value-flow.mjs
 * @description Finds the places where a value flows into a slot that a type describes (an argument,
 *   a typed variable, a returned value, a cast, the props of a component) and hands the two types to
 *   the structural links.
 * @layer infrastructure
 */
import ts from "typescript";
import { isMemberless } from "./structural-links.mjs";
import { isTransparent } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./structural-links.mjs").StructuralLinks} StructuralLinks */

/** The expressions that carry a value built elsewhere. An object literal is linked key by key. */
const CARRIERS = new Set([
  ts.SyntaxKind.Identifier,
  ts.SyntaxKind.ThisKeyword,
  ts.SyntaxKind.NewExpression,
  ts.SyntaxKind.CallExpression,
  ts.SyntaxKind.PropertyAccessExpression,
  ts.SyntaxKind.ElementAccessExpression,
  ts.SyntaxKind.AwaitExpression,
  ts.SyntaxKind.ParenthesizedExpression,
  ts.SyntaxKind.ConditionalExpression,
  ts.SyntaxKind.BinaryExpression,
  ts.SyntaxKind.NonNullExpression,
  ts.SyntaxKind.AsExpression,
  ts.SyntaxKind.SatisfiesExpression,
]);

/** An assertion to one of these names no slot: the place around it does. */
const UNTYPED = ts.TypeFlags.Any | ts.TypeFlags.Unknown;

/**
 * @param {ts.Node} node
 * @returns {node is ts.CallExpression | ts.NewExpression}
 */
const isCallLike = (node) => ts.isCallExpression(node) || ts.isNewExpression(node);

/** @param {ts.Node} node */
const isCast = (node) => ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);

/** @type {(call: ts.CallExpression | ts.NewExpression, value: ts.Node) => number} */
const argumentPosition = (call, value) =>
  call.arguments?.findIndex((argument) => argument === value) ?? -1;

/**
 * @description Whether the place of an expression gives it a type other than its own.
 * @param {ts.Node} value - The expression.
 * @returns {boolean} True when a slot around it can have a declared type.
 */
function isInSlot(value) {
  const { parent } = value;
  if (isCallLike(parent)) return argumentPosition(parent, value) >= 0;
  if (ts.isVariableDeclaration(parent) || ts.isPropertyDeclaration(parent)) {
    return parent.initializer === value && !!parent.type;
  }
  if (ts.isParameter(parent) || ts.isPropertyAssignment(parent)) {
    return parent.initializer === value;
  }
  if (ts.isArrowFunction(parent)) return parent.body === value;
  if (ts.isBinaryExpression(parent)) {
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.right === value;
  }
  if (ts.isSatisfiesExpression(parent) || ts.isAsExpression(parent)) {
    return parent.expression === value;
  }
  if (ts.isConditionalExpression(parent)) return parent.condition !== value;
  return (
    ts.isReturnStatement(parent) ||
    ts.isYieldExpression(parent) ||
    ts.isJsxExpression(parent) ||
    ts.isArrayLiteralExpression(parent)
  );
}

/**
 * @description Links a value to the slot its place gives it. An argument is linked to the declared
 *   parameter too: inference replaces a type parameter with the argument's own type, and only the
 *   parameter's constraint still names the port.
 * @param {TreeProgram} program - The program.
 * @param {StructuralLinks} structure - Links the two types.
 * @param {ts.Node} value - The node to read; anything but a carried value in a slot is left alone.
 */
export function linkFlowingValue({ checker }, structure, value) {
  if (!CARRIERS.has(value.kind) || !isInSlot(value)) return;
  const type = checker.getTypeAtLocation(value);
  if (isMemberless(type)) return;
  structure.link(type, checker.getContextualType(/** @type {ts.Expression} */ (value)), value);

  const { parent } = value;
  if (!isCallLike(parent)) return;
  const parameters = checker.getResolvedSignature(parent)?.getDeclaration()?.parameters;
  const parameter = parameters?.[Math.min(argumentPosition(parent, value), parameters.length - 1)];
  if (!parameter) return;
  const slot = checker.getTypeAtLocation(parameter);
  const constraint =
    slot.flags & ts.TypeFlags.TypeParameter ? checker.getBaseConstraintOfType(slot) : undefined;
  structure.link(type, constraint ?? slot, value);
}

/**
 * @description Links a value to the slot a chain of assertions carries it into. In
 *   `value as unknown as Port` and in `const port: Port = value as any` the value's own type is gone
 *   by the time it reaches the slot, so it is read from inside the chain.
 * @param {TreeProgram} program - The program.
 * @param {StructuralLinks} structure - Links the two types.
 * @param {ts.AssertionExpression} assertion - One assertion; only the outermost of a chain links.
 */
export function linkAssertedValue({ checker }, structure, assertion) {
  /** @type {ts.Expression} */
  let outermost = assertion;
  while (isTransparent(outermost.parent)) {
    if (isCast(outermost.parent)) return;
    outermost = outermost.parent;
  }
  /** @type {ts.Expression} */
  let value = assertion.expression;
  while (isTransparent(value)) value = value.expression;

  const asserted = checker.getTypeAtLocation(assertion);
  const slot = asserted.flags & UNTYPED ? checker.getContextualType(outermost) : asserted;
  if (slot) structure.link(checker.getTypeAtLocation(value), slot, assertion);
}

/**
 * @description Links an object spread into JSX props to the type of those props.
 * @param {TreeProgram} program - The program.
 * @param {StructuralLinks} structure - Links the two types.
 * @param {ts.JsxSpreadAttribute} spread - The spread.
 */
export function linkSpreadProps({ checker }, structure, spread) {
  const props = checker.getContextualType(spread.parent);
  if (props) structure.link(checker.getTypeAtLocation(spread.expression), props, spread);
}
