// @ts-check
/**
 * @file reference-shape.mjs
 * @description What the place of a name says about the reference it makes: whether it stands in a
 *   type or in code that runs, and which call it is an argument of.
 * @layer infrastructure
 */
import ts from "typescript";

/**
 * @description The outermost access a name ends: `X` in `X.a`, `ns.X` in `ns.X.a`.
 * @param {ts.Node} name - The name.
 * @returns {ts.Node} The access, or the name itself when it ends none.
 */
export function accessEndingAt(name) {
  let access = name;
  while (ts.isPropertyAccessExpression(access.parent) && access.parent.name === access) {
    access = access.parent;
  }
  return access;
}

/**
 * @description Whether a reference names a type or runs. It is a type inside a type node, inside the
 *   computed name of a type's member (`[brand]: true`), and in every heritage clause but a class's
 *   `extends`, which builds on a value.
 * @param {ts.Node} name - The name.
 * @returns {"type" | "value"} The kind of the reference.
 */
export function referenceKind(name) {
  for (let child = name; child.parent; child = child.parent) {
    const { parent } = child;
    if (ts.isExpressionWithTypeArguments(parent)) {
      if (!ts.isHeritageClause(parent.parent)) continue;
      const isBaseClass =
        parent.parent.token === ts.SyntaxKind.ExtendsKeyword &&
        ts.isClassLike(parent.parent.parent);
      return isBaseClass ? "value" : "type";
    }
    if (ts.isTypeNode(parent)) return "type";
    const isMemberSignature = ts.isPropertySignature(parent) || ts.isMethodSignature(parent);
    if (isMemberSignature && parent.name === child) return "type";
  }
  return "value";
}

/** @param {ts.Expression} callee */
function calleeName(callee) {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return ts.isIdentifier(callee) ? callee.text : "";
}

/**
 * @description The call a name is an argument of, through any member read of it: the seam where a
 *   token is registered or a handler is handed over.
 * @param {ts.Node} name - The name.
 * @returns {string} `callee#index`, or an empty text outside an argument.
 */
export function argumentContext(name) {
  let argument = name;
  while (ts.isPropertyAccessExpression(argument.parent)) argument = argument.parent;
  const call = argument.parent;
  if (!ts.isCallExpression(call) && !ts.isNewExpression(call)) return "";
  const position = call.arguments?.findIndex((each) => each === argument) ?? -1;
  return position < 0 ? "" : `${calleeName(call.expression)}#${position}`;
}

/**
 * @description Whether an identifier is the name of a declaration and so refers to nothing. `a.b`
 *   and `import.meta` carry a name too and declare nothing.
 * @param {ts.Identifier | ts.PrivateIdentifier} name - The identifier.
 * @returns {boolean} True for a declaration's own name.
 */
export function isDeclarationName(name) {
  const { parent } = name;
  if (ts.isPropertyAccessExpression(parent) || ts.isMetaProperty(parent)) return false;
  return /** @type {{ name?: ts.Node }} */ (parent).name === name;
}
