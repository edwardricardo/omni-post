// @ts-check
/**
 * @file syntax.mjs
 * @description What the symbol graph reads from the shape of the code alone, with no type checker:
 *   the name a member goes by, the value behind assertions, and what an initializer runs.
 * @layer infrastructure
 */
import ts from "typescript";

/**
 * @description The name a member is known by. A computed name keeps its expression in brackets, so
 *   it never meets a plain name.
 * @param {ts.Node | undefined} name - The member's name node.
 * @returns {string | undefined} The name, or undefined for a member that has none.
 */
export function memberName(name) {
  if (!name) return undefined;
  if (
    ts.isIdentifier(name) ||
    ts.isPrivateIdentifier(name) ||
    ts.isStringLiteralLike(name) ||
    ts.isNumericLiteral(name)
  ) {
    return name.text;
  }
  return ts.isComputedPropertyName(name) ? `[${name.expression.getText()}]` : undefined;
}

/**
 * @description Whether an expression is a function written in place.
 * @param {ts.Expression | undefined} expression - The expression.
 * @returns {boolean} True for an arrow function and a function expression.
 */
export const isFunctionValue = (expression) =>
  !!expression && (ts.isArrowFunction(expression) || ts.isFunctionExpression(expression));

/**
 * @description Whether an expression only changes how the value inside it is typed or grouped.
 * @param {ts.Node} node - The node.
 * @returns {node is ts.AssertionExpression | ts.SatisfiesExpression | ts.NonNullExpression | ts.ParenthesizedExpression}
 *   True for assertions, `satisfies`, `!` and parentheses.
 */
export const isTransparent = (node) =>
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isSatisfiesExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isParenthesizedExpression(node);

/**
 * @description The value an initializer declares, behind assertions, parentheses and
 *   `Object.freeze`, so a frozen table is indexed as the table it is.
 * @param {ts.Expression | undefined} initializer - The initializer.
 * @returns {ts.Expression | undefined} The value.
 */
export function declaredValue(initializer) {
  if (!initializer) return undefined;
  if (isTransparent(initializer)) return declaredValue(initializer.expression);
  const isFreeze =
    ts.isCallExpression(initializer) &&
    initializer.arguments.length === 1 &&
    initializer.expression.getText() === "Object.freeze";
  return isFreeze ? declaredValue(initializer.arguments[0]) : initializer;
}

/**
 * @description Whether an initializer calls, constructs or awaits something when its module loads: a
 *   constant nothing reads may still be there for that effect.
 * @param {ts.Node | undefined} initializer - The initializer.
 * @returns {boolean} True when a call sits outside every function and class body.
 */
export function callsWhenLoaded(initializer) {
  if (!initializer || ts.isFunctionLike(initializer) || ts.isClassLike(initializer)) return false;
  if (
    ts.isCallExpression(initializer) ||
    ts.isNewExpression(initializer) ||
    ts.isTaggedTemplateExpression(initializer) ||
    ts.isAwaitExpression(initializer)
  ) {
    return true;
  }
  return ts.forEachChild(initializer, (child) => callsWhenLoaded(child) || undefined) ?? false;
}

/**
 * @description The type literals an alias is made of, through unions, intersections and parentheses.
 * @param {ts.TypeNode} type - The aliased type.
 * @returns {ts.TypeLiteralNode[]} The literals whose members are the alias's own.
 */
export function aliasedLiterals(type) {
  if (ts.isTypeLiteralNode(type)) return [type];
  if (ts.isParenthesizedTypeNode(type)) return aliasedLiterals(type.type);
  if (ts.isIntersectionTypeNode(type) || ts.isUnionTypeNode(type)) {
    return type.types.flatMap(aliasedLiterals);
  }
  return [];
}

/**
 * @description Whether an import or a re-export is erased when the code is compiled, so its module
 *   is never loaded.
 * @param {ts.ImportDeclaration | ts.ExportDeclaration} statement - The statement.
 * @returns {boolean} True when every name it brings is a type.
 */
export function isTypeOnly(statement) {
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return true;
    const clause = statement.exportClause;
    return !!clause && ts.isNamedExports(clause) && everyNameIsType(clause.elements);
  }
  const clause = statement.importClause;
  if (!clause) return false;
  if (clause.isTypeOnly) return true;
  const bindings = clause.namedBindings;
  return (
    !clause.name && !!bindings && ts.isNamedImports(bindings) && everyNameIsType(bindings.elements)
  );
}

/** @param {readonly (ts.ImportSpecifier | ts.ExportSpecifier)[]} names */
const everyNameIsType = (names) => names.length > 0 && names.every((name) => name.isTypeOnly);

/**
 * @description Whether a node is a call of `import()`.
 * @param {ts.Node} node - The node.
 * @returns {node is ts.CallExpression} True for `import(...)`.
 */
export const isImportCall = (node) =>
  ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword;
