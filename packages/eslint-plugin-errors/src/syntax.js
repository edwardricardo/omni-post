// @ts-check
/**
 * @file syntax.js
 * @description How the plugin's rules read the syntax tree, one copy for both: what a TypeScript
 *   type wrapper hides, the name a member's key fixes, and the expression under the wrappers and
 *   optional chains that leave its value as it is. A rule that reads a node another way than its
 *   sibling would report a shape the other misses, so neither keeps a reader of its own.
 * @layer infrastructure
 */

/** TypeScript expressions that change the type of the expression they wrap and not its value. */
export const TYPE_WRAPPERS = new Set([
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
 * @description Whether a value is a node of the syntax tree.
 * @param {unknown} value
 * @returns {value is AstNode} True for an object with a string `type`.
 */
export function isNode(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (/** @type {{ type?: unknown }} */ (value).type) === "string"
  );
}

/**
 * @description Reads a value the caller knows is a node as one.
 * @param {unknown} value
 * @returns {AstNode} The same value.
 */
export function asNode(value) {
  return /** @type {AstNode} */ (value);
}

/**
 * @description The expression under every TypeScript type wrapper around it.
 * @param {unknown} expression An expression.
 * @returns {AstNode | null} The expression its TypeScript type wrappers hold, read through each.
 */
export function unwrap(expression) {
  let current = expression;
  while (isNode(current) && TYPE_WRAPPERS.has(current.type)) current = current.expression;
  return isNode(current) ? current : null;
}

/**
 * @description The expression under every type wrapper and every optional chain around it, in any
 *   order: an optional chain changes when the value is read, not which value it is.
 * @param {unknown} expression An expression.
 * @returns {AstNode | null} The expression the wrappers and chains hold.
 */
export function unwrapValue(expression) {
  let current = unwrap(expression);
  while (current?.type === "ChainExpression") current = unwrap(current.expression);
  return current;
}

/**
 * @param {AstNode} key A computed key.
 * @returns {string | null} The string it is, when the source fixes it: a string literal, or a
 *   template literal with no expression.
 */
function staticString(key) {
  if (key.type === "Literal") return typeof key.value === "string" ? key.value : null;
  if (key.type !== "TemplateLiteral") return null;
  const { expressions, quasis } = key;
  if (!Array.isArray(expressions) || expressions.length > 0 || !Array.isArray(quasis)) return null;
  const [quasi] = quasis;
  const cooked = isNode(quasi) ? /** @type {{ cooked?: unknown }} */ (quasi.value).cooked : null;
  return typeof cooked === "string" ? cooked : null;
}

/**
 * @description The name the key of a member or of a property reads.
 * @param {unknown} key The key of a member or of a property.
 * @param {unknown} computed Whether the key is written in brackets.
 * @returns {string | null} The name the key reads, when the source fixes it.
 */
export function keyName(key, computed) {
  if (!isNode(key)) return null;
  // An object's key may be written as a string without brackets: `{ "error": message }`.
  if (computed === true || key.type === "Literal") return staticString(key);
  return typeof key.name === "string" ? key.name : null;
}

/**
 * @description The name of the property a member expression reads.
 * @param {AstNode} member A `MemberExpression`.
 * @returns {string | null} The name of the property it reads, when the source fixes it.
 */
export function propertyName(member) {
  return keyName(member.property, member.computed);
}
