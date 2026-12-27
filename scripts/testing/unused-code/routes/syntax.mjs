// @ts-check
/**
 * @file syntax.mjs
 * @description The questions about syntax and symbols that the readers of the routes and of their
 *   callers share. None of them follows a value: that is `folding.mjs`.
 * @layer infrastructure
 */
import ts from "typescript";

/**
 * @description The name of a member written as text; a computed name has none.
 * @param {ts.ObjectLiteralElementLike} member - A member of an object literal.
 * @returns {string | undefined} The name.
 */
export function memberName(member) {
  const { name } = member;
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name)) ? name.text : undefined;
}

/**
 * @description The member of an object literal with a given name.
 * @param {ts.Node | undefined} object - What may be an object literal.
 * @param {string} name - The member's name.
 * @returns {ts.ObjectLiteralElementLike | undefined} The first member of that name.
 */
export function memberOf(object, name) {
  if (!object || !ts.isObjectLiteralExpression(object)) return undefined;
  return object.properties.find((member) => memberName(member) === name);
}

/**
 * @description The value an object literal gives a name with `name: value`.
 * @param {ts.Node | undefined} object - What may be an object literal.
 * @param {string} name - The member's name.
 * @returns {ts.Expression | undefined} The value's expression.
 */
export function assignedValue(object, name) {
  const member = memberOf(object, name);
  return member && ts.isPropertyAssignment(member) ? member.initializer : undefined;
}

/**
 * @description The name an element of a destructured parameter reads from the argument.
 * @param {ts.BindingElement} element - The element.
 * @returns {string | undefined} The property's name; undefined for a computed or nested one.
 */
export function boundPropertyName({ propertyName, name }) {
  if (propertyName && (ts.isIdentifier(propertyName) || ts.isStringLiteral(propertyName))) {
    return propertyName.text;
  }
  return ts.isIdentifier(name) ? name.text : undefined;
}

/**
 * @description The declared symbol a reference leads to, through its import. A property access is
 *   read by the property's name.
 * @param {ts.TypeChecker} checker - The program's checker.
 * @param {ts.Expression} reference - The reference.
 * @returns {ts.Symbol | undefined} The symbol.
 */
export function referencedSymbol(checker, reference) {
  const named = ts.isPropertyAccessExpression(reference) ? reference.name : reference;
  const symbol = checker.getSymbolAtLocation(named);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/**
 * @description Whether a declaration is a variable, and whether it can be assigned again.
 * @param {ts.Declaration | undefined} declaration - The declaration.
 * @param {boolean} constant - True to ask for a `const`, false for a variable that can change.
 * @returns {declaration is ts.VariableDeclaration} True when it is that kind of variable.
 */
export function isVariable(declaration, constant) {
  return (
    declaration !== undefined &&
    ts.isVariableDeclaration(declaration) &&
    ts.isVariableDeclarationList(declaration.parent) &&
    Boolean(declaration.parent.flags & ts.NodeFlags.Const) === constant
  );
}

/**
 * @description Whether an expression is written as a string: a literal, a template, or a sum whose
 *   type is a string.
 * @param {ts.TypeChecker} checker - The program's checker.
 * @param {ts.Node} node - The node.
 * @returns {node is ts.Expression} True for a string expression.
 */
export function isStringExpression(checker, node) {
  if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) return true;
  return isSum(node) && Boolean(checker.getTypeAtLocation(node).flags & ts.TypeFlags.StringLike);
}

/**
 * @description Whether a node joins two operands with `+`.
 * @param {ts.Node} node - The node.
 * @returns {node is ts.BinaryExpression} True for a sum.
 */
export const isSum = (node) =>
  ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;

/**
 * @description The name a call is made by: `fetch` for `fetch(…)`, `get` for `client.get(…)`.
 * @param {ts.CallExpression | ts.NewExpression} call - The call.
 * @returns {string} The name; empty when the callee has none.
 */
export function calleeName({ expression }) {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return ts.isIdentifier(expression) ? expression.text : "";
}

/** The methods of a server or of an HTTP client that name the method of the request. */
const VERBS = new Set(["get", "post", "put", "patch", "delete", "head", "options", "all"]);

/**
 * @description The method a call names by the verb it is made with: `POST` for `client.post(…)`.
 * @param {ts.CallExpression | ts.NewExpression} call - The call.
 * @returns {string | undefined} The method; undefined for any other call.
 */
export function verbOfCall(call) {
  const name = calleeName(call);
  return ts.isPropertyAccessExpression(call.expression) && VERBS.has(name)
    ? name.toUpperCase()
    : undefined;
}
