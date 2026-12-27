// @ts-check
/**
 * @file module-loads.mjs
 * @description Reads which modules the code loads: the imports and re-exports that are not erased,
 *   the names a module hands on, and `import()`. The namespace an `import()` returns may leave the
 *   expression whole (returned, passed, stored), and then every export of its module may be read
 *   where the graph cannot follow. A load whose module no literal names is kept in a list.
 * @layer infrastructure
 */
import ts from "typescript";
import { siteOf } from "./edge-list.mjs";
import { isImportCall, isTypeOnly } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./declarations.mjs").Declarations} Declarations */
/** @typedef {import("./edge-list.mjs").EdgeList} EdgeList */
/** @typedef {import("./node-index.mjs").GraphNode} GraphNode */
/** @typedef {import("./references.mjs").ReferenceReader} ReferenceReader */
/** @typedef {import("./type-queries.mjs").TypeQueries} TypeQueries */
/** @typedef {{ cat: string, site: string, text: string }} DynamicLoad */

/** How much of an unfollowed load is kept: enough to read it in a report. */
const LONGEST_TEXT = 120;

/** @type {(parent: ts.Node, object: ts.Node) => boolean} */
const readsMemberOf = (parent, object) =>
  (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
  parent.expression === object;

/** Reads the loads of one program. */
export class ModuleLoads {
  /** @type {DynamicLoad[]} */
  dynamic = [];
  /** @type {TreeProgram} */
  #program;
  /** @type {Declarations} */
  #declarations;
  /** @type {TypeQueries} */
  #types;
  /** @type {EdgeList} */
  #edges;
  /** @type {ReferenceReader} */
  #references;

  /**
   * @param {object} graph
   * @param {TreeProgram} graph.program - The program.
   * @param {Declarations} graph.declarations - Its nodes.
   * @param {TypeQueries} graph.types - The questions to its checker.
   * @param {EdgeList} graph.edges - Receives the edges.
   * @param {ReferenceReader} graph.references - Reaches the exports of an escaping namespace.
   */
  constructor({ program, declarations, types, edges, references }) {
    this.#program = program;
    this.#declarations = declarations;
    this.#types = types;
    this.#edges = edges;
    this.#references = references;
  }

  /**
   * @method statement
   * @description Reads an import or a re-export. A re-exported name is no use of what it names, but a
   *   file a framework loads by name hands it over, so it gets an edge of its own kind.
   * @param {ts.ImportDeclaration | ts.ExportDeclaration} statement - The statement.
   */
  statement(statement) {
    const source = this.#declarations.index.nodeOf(statement.getSourceFile());
    if (statement.moduleSpecifier && !isTypeOnly(statement)) {
      this.#load(source, statement.moduleSpecifier);
    }
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) return;
    if (!statement.exportClause || !ts.isNamedExports(statement.exportClause)) return;
    for (const name of statement.exportClause.elements)
      if (!name.isTypeOnly) this.#handOn(source, name);
  }

  /**
   * @method call
   * @description Reads `import()` and `require()`; any other call is left alone.
   * @param {ts.CallExpression} call - The call.
   */
  call(call) {
    const isImport = isImportCall(call);
    const [specifier] = call.arguments;
    if (isImport && specifier && ts.isStringLiteralLike(specifier)) {
      const source = this.#declarations.index.ownerOf(call);
      this.#load(source, specifier);
      if (source && this.#escapes(call)) this.#everyExport(source, specifier, call);
      return;
    }
    const isRequire = ts.isIdentifier(call.expression) && call.expression.text === "require";
    if (!isImport && !isRequire) return;
    const { categoryOf, relative } = this.#program;
    this.dynamic.push({
      cat: categoryOf(relative(call.getSourceFile().fileName)),
      site: siteOf(this.#program, call),
      text: call.getText().replace(/\s+/g, " ").slice(0, LONGEST_TEXT),
    });
  }

  /** @type {(source: GraphNode | undefined, specifier: ts.Expression) => void} */
  #load(source, specifier) {
    const { index } = this.#declarations;
    const symbol = this.#program.checker.getSymbolAtLocation(specifier);
    for (const declaration of symbol?.declarations ?? []) {
      const loaded = ts.isSourceFile(declaration) && index.nodeOf(declaration);
      if (loaded) this.#edges.add(source, loaded, "import", "", specifier);
    }
  }

  /** @type {(source: GraphNode | undefined, name: ts.ExportSpecifier) => void} */
  #handOn(source, name) {
    const { index } = this.#declarations;
    const symbol = this.#program.checker.getExportSpecifierLocalTargetSymbol(name);
    if (!symbol) return;
    for (const declaration of this.#types.declarationsOf(this.#types.unaliased(symbol))) {
      const node = this.#types.ownerOf(declaration) === "repo" && index.nodeOf(declaration);
      if (node) this.#edges.add(source, node, "reexport", "", name.name);
    }
  }

  /** @type {(source: GraphNode, specifier: ts.Expression, at: ts.Node) => void} */
  #everyExport(source, specifier, at) {
    const { checker } = this.#program;
    const moduleSymbol = checker.getSymbolAtLocation(specifier);
    if (!moduleSymbol) return;
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      this.#references.exportOf(source, this.#types.unaliased(exported), "import()", at);
    }
  }

  /**
   * Whether the namespace an `import()` returns leaves the expression whole. A member read and a
   * destructuring name what they read, so they keep it.
   * @param {ts.CallExpression} call
   */
  #escapes(call) {
    /** @type {ts.Expression} */
    let namespace = call;
    while (
      ts.isAwaitExpression(namespace.parent) ||
      ts.isParenthesizedExpression(namespace.parent)
    ) {
      namespace = namespace.parent;
    }
    const { parent } = namespace;
    if (readsMemberOf(parent, namespace)) return false;
    if (!ts.isVariableDeclaration(parent) || parent.initializer !== namespace) return true;
    if (ts.isObjectBindingPattern(parent.name)) return false;
    return !ts.isIdentifier(parent.name) || this.#isUsedWhole(parent.name);
  }

  /** @param {ts.Identifier} variable */
  #isUsedWhole(variable) {
    const { checker } = this.#program;
    const symbol = checker.getSymbolAtLocation(variable);
    /** @type {(node: ts.Node) => boolean} */
    const hasWholeUse = (node) => {
      const isUse =
        ts.isIdentifier(node) &&
        node !== variable &&
        node.text === variable.text &&
        checker.getSymbolAtLocation(node) === symbol;
      if (isUse && !readsMemberOf(node.parent, node)) return true;
      return ts.forEachChild(node, (child) => hasWholeUse(child) || undefined) ?? false;
    };
    return hasWholeUse(variable.getSourceFile());
  }
}
