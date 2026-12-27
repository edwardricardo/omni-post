// @ts-check
/**
 * @file parameters.mjs
 * @description What stands for a parameter inside the body of a helper: the parameter's own symbol,
 *   the symbol of one destructured property, or, for a parameter read whole (`options.endpoint`), a
 *   reference to one of its properties. A helper's body is read with these bound to what one call
 *   gives them.
 * @layer infrastructure
 */
import ts from "typescript";
import { boundPropertyName } from "./syntax.mjs";

/**
 * @typedef {object} PropertyReference One property of a parameter read whole.
 * @property {ts.Symbol} parameter - The parameter.
 * @property {string} property - The property's name.
 */

/** @typedef {ts.Symbol | PropertyReference} Bound What a helper's body names to read an argument. */
/** @typedef {ReadonlyMap<Bound, readonly string[]>} Environment The values one call binds. */

/**
 * @typedef {object} Reading What every reader of values needs.
 * @property {ts.TypeChecker} checker - The program's checker.
 * @property {ReadonlySet<ts.SourceFile>} repositoryFiles - The files whose helpers are followed.
 * @property {Map<ts.Symbol, Map<string, PropertyReference>>} propertyReferences - One reference per
 *   parameter and property, so that two readings of `options.endpoint` compare as the same thing.
 */

/**
 * @description Starts a reading over a program.
 * @param {ts.TypeChecker} checker - The program's checker.
 * @param {readonly ts.SourceFile[]} repositoryFiles - The files the repository owns.
 * @returns {Reading} The reading.
 */
export const startReading = (checker, repositoryFiles) => ({
  checker,
  repositoryFiles: new Set(repositoryFiles),
  propertyReferences: new Map(),
});

/**
 * @description The one reference that stands for a property of a parameter.
 * @param {Reading} reading - The reading.
 * @param {ts.Symbol} parameter - The parameter.
 * @param {string} property - The property's name.
 * @returns {PropertyReference} The same object for the same pair.
 */
export function propertyReference({ propertyReferences }, parameter, property) {
  const known = propertyReferences.get(parameter) ?? new Map();
  propertyReferences.set(parameter, known);
  const reference = known.get(property) ?? { parameter, property };
  known.set(property, reference);
  return reference;
}

/**
 * @description The reference an expression makes to a property of a parameter read whole.
 * @param {Reading} reading - The reading.
 * @param {ts.Node} node - What may be `options.endpoint`.
 * @returns {PropertyReference | undefined} The reference; undefined for anything else.
 */
export function readPropertyReference(reading, node) {
  if (!ts.isPropertyAccessExpression(node) || !ts.isIdentifier(node.expression)) return undefined;
  const symbol = reading.checker.getSymbolAtLocation(node.expression);
  const declaration = symbol?.valueDeclaration;
  if (!symbol || !declaration || !ts.isParameter(declaration)) return undefined;
  return ts.isIdentifier(declaration.name)
    ? propertyReference(reading, symbol, node.name.text)
    : undefined;
}

/**
 * @description Whether a node reads what a parameter was given, in any of the three forms.
 * @param {Reading} reading - The reading.
 * @param {ts.Node} node - The node.
 * @param {Bound} bound - What stands for the parameter.
 * @returns {boolean} True when the node is that reading.
 */
export const readsBound = (reading, node, bound) =>
  (ts.isIdentifier(node) && reading.checker.getSymbolAtLocation(node) === bound) ||
  readPropertyReference(reading, node) === bound;

/**
 * @description Whether an expression reads a parameter of the function around it.
 * @param {Reading} reading - The reading.
 * @param {ts.Expression} expression - The expression.
 * @returns {boolean} True for a parameter, a destructured one or a property of one read whole.
 */
export function readsParameter(reading, expression) {
  if (ts.isPropertyAccessExpression(expression)) {
    return readPropertyReference(reading, expression) !== undefined;
  }
  if (!ts.isIdentifier(expression)) return false;
  /** @type {ts.Node | undefined} */
  let declaration = reading.checker.getSymbolAtLocation(expression)?.valueDeclaration;
  while (declaration && ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
  return declaration !== undefined && ts.isParameter(declaration);
}

/**
 * @description What stands, inside a helper, for one argument of a call or for one property of it.
 * @param {Reading} reading - The reading.
 * @param {ts.SignatureDeclaration} helper - The helper.
 * @param {number} position - The argument's position.
 * @param {string | undefined} property - The property, when the path is one property of the argument.
 * @returns {Bound | undefined} What the body reads; undefined when it has no name for it.
 */
export function boundOfArgument(reading, helper, position, property) {
  const { checker } = reading;
  const name = helper.parameters[position]?.name;
  if (!name) return undefined;
  if (ts.isIdentifier(name)) {
    const symbol = checker.getSymbolAtLocation(name);
    return symbol && property !== undefined ? propertyReference(reading, symbol, property) : symbol;
  }
  if (property === undefined || !ts.isObjectBindingPattern(name)) return undefined;
  const element = name.elements.find(
    (candidate) => ts.isIdentifier(candidate.name) && boundPropertyName(candidate) === property
  );
  return element && checker.getSymbolAtLocation(element.name);
}
