// @ts-check
/**
 * @file node-index.mjs
 * @description The nodes of the symbol graph and the way back to them: from a declaration, from the
 *   symbol of a top-level declaration, and from any place in the code to the nearest node around it.
 *   One node can have several declarations: the overloads of a function, a getter and its setter, an
 *   interface and the constant merged into it.
 * @layer infrastructure
 */
import ts from "typescript";
import { memberName } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./file-categories.mjs").FileCategory} FileCategory */

/**
 * @typedef {"module" | "function" | "class" | "const" | "interface" | "type" | "enum" | "namespace"
 *   | "method" | "port-method" | "key" | "enum-member"} NodeKind
 */

/**
 * @typedef {object} GraphNode
 * @property {number} id - Its place in the list of nodes.
 * @property {NodeKind} kind - What it declares.
 * @property {FileCategory} cat - The category of its file, or the one production gives it by loading it.
 * @property {string} file - The path of its file from the tree's root.
 * @property {number} line - The line of its first declaration, from 1.
 * @property {number} lines - How many lines its declarations take; 0 for a module.
 * @property {string} name - Its name; a computed one keeps its brackets.
 * @property {number | null} container - The node it is a member of; null at the top level.
 * @property {boolean} exported - Whether its module exports it.
 * @property {Set<string>} flags - What the sweep needs to know beyond its kind.
 */

/** A declaration that can carry a name. @typedef {ts.Declaration & { name?: ts.Node }} NamedDeclaration */

/**
 * @description The symbol the binder gave a declaration. The checker's own question takes a name
 *   node, which a default export and a file do not have.
 * @param {ts.Node} declaration - The declaration.
 * @returns {ts.Symbol | undefined} Its symbol.
 */
export const symbolOf = (declaration) =>
  /** @type {{ symbol?: ts.Symbol }} */ (/** @type {unknown} */ (declaration)).symbol;

/** The nodes of one graph, in the order they were declared. */
export class NodeIndex {
  /** @type {GraphNode[]} */
  nodes = [];
  /** @type {TreeProgram} */
  #program;
  /** @type {Map<ts.Node, GraphNode>} */
  #byDeclaration = new Map();
  /** @type {Map<ts.Symbol, GraphNode>} */
  #bySymbol = new Map();
  /** @type {Map<string, GraphNode>} */
  #byMember = new Map();

  /** @param {TreeProgram} program - The program the nodes come from. */
  constructor(program) {
    this.#program = program;
  }

  /**
   * @method nodeOf
   * @description The node a declaration belongs to.
   * @param {ts.Node} declaration - The declaration, or a source file for its module.
   * @returns {GraphNode | undefined} The node, or undefined when the declaration has none of its own.
   */
  nodeOf(declaration) {
    return this.#byDeclaration.get(declaration);
  }

  /**
   * @method ofSymbol
   * @description The node of a top-level declaration's symbol.
   * @param {ts.Symbol} symbol - The symbol.
   * @returns {GraphNode | undefined} The node.
   */
  ofSymbol(symbol) {
    return this.#bySymbol.get(symbol);
  }

  /**
   * @method ownerOf
   * @description The nearest node around a place in the code, which owns what the place does.
   * @param {ts.Node | undefined} place - The place.
   * @returns {GraphNode | undefined} The node; undefined only outside the repository's files.
   */
  ownerOf(place) {
    for (let node = place; node; node = node.parent) {
      const owner = this.#byDeclaration.get(node);
      if (owner) return owner;
    }
    return undefined;
  }

  /**
   * @method addModule
   * @description Adds the node of a file's top-level statements.
   * @param {ts.SourceFile} sourceFile - The file.
   */
  addModule(sourceFile) {
    const file = this.#program.relative(sourceFile.fileName);
    const node = this.#add("module", sourceFile, file.slice(file.lastIndexOf("/") + 1));
    node.line = 1;
    this.#byDeclaration.set(sourceFile, node);
  }

  /**
   * @method addTopLevel
   * @description Adds a top-level declaration, or attaches it to the node its symbol already has.
   * @param {NodeKind} kind - What it declares.
   * @param {NamedDeclaration} declaration - The declaration.
   * @param {string} name - Its name.
   * @returns {GraphNode} The node.
   */
  addTopLevel(kind, declaration, name) {
    const symbol = symbolOf(declaration);
    let node = symbol && this.#bySymbol.get(symbol);
    if (!node) {
      node = this.#add(kind, declaration.name ?? declaration, name);
      if (symbol) this.#bySymbol.set(symbol, node);
    } else if (node.kind !== kind) node.flags.add(`merged-${kind}`);
    this.#attach(node, declaration);
    const modifiers = ts.getCombinedModifierFlags(declaration);
    if (modifiers & ts.ModifierFlags.Export) node.exported = true;
    if (modifiers & ts.ModifierFlags.Ambient) node.flags.add("ambient");
    return node;
  }

  /**
   * @method addDefaultExport
   * @description Adds the value a module exports by default with no name of its own.
   * @param {ts.ExportAssignment} statement - The export statement.
   * @returns {GraphNode} The node.
   */
  addDefaultExport(statement) {
    const node = this.#add("const", statement, "default");
    this.#attach(node, statement);
    node.exported = true;
    node.flags.add("default-export");
    return node;
  }

  /**
   * @method addMember
   * @description Adds a member of a container, or attaches it to the node of the same name: a static
   *   member and an instance member are two.
   * @param {NodeKind} kind - What it declares.
   * @param {GraphNode} container - The node it is a member of.
   * @param {NamedDeclaration} declaration - The declaration.
   */
  addMember(kind, container, declaration) {
    const name = memberName(declaration.name);
    if (name === undefined || !declaration.name) return;
    const modifiers = ts.getCombinedModifierFlags(declaration);
    const isStatic = !!(modifiers & ts.ModifierFlags.Static);
    const key = `${container.id}:${isStatic ? "static" : "instance"}:${name}`;
    let node = this.#byMember.get(key);
    if (!node) {
      node = this.#add(kind, declaration.name, name, container);
      this.#byMember.set(key, node);
      if (isStatic) node.flags.add("static");
      if (ts.isPrivateIdentifier(declaration.name) || modifiers & ts.ModifierFlags.Private) {
        node.flags.add("private");
      } else if (modifiers & ts.ModifierFlags.Protected) node.flags.add("protected");
      if (modifiers & ts.ModifierFlags.Abstract) node.flags.add("abstract");
      if (ts.isComputedPropertyName(declaration.name)) node.flags.add("computed");
    }
    this.#attach(node, declaration);
  }

  /**
   * @method addAnonymousMember
   * @description Adds a member of a type literal no alias names. Two literals inside one owner keep
   *   their members apart.
   * @param {GraphNode} owner - The nearest node around the literal.
   * @param {ts.TypeLiteralNode} literal - The literal.
   * @param {NamedDeclaration} declaration - The member.
   * @returns {GraphNode | undefined} The node the first time its name is seen, else undefined.
   */
  addAnonymousMember(owner, literal, declaration) {
    const name = memberName(declaration.name);
    if (name === undefined || !declaration.name) return undefined;
    const key = `${owner.id}:literal ${literal.pos}:${name}`;
    const known = this.#byMember.get(key);
    const node = known ?? this.#add("port-method", declaration.name, name, owner);
    if (!known) {
      node.flags.add("anon");
      if (ts.isComputedPropertyName(declaration.name)) node.flags.add("computed");
      this.#byMember.set(key, node);
    }
    this.#attach(node, declaration);
    return known ? undefined : node;
  }

  /**
   * @param {NodeKind} kind
   * @param {ts.Node} at
   * @param {string} name
   * @param {GraphNode} [container]
   * @returns {GraphNode}
   */
  #add(kind, at, name, container) {
    const sourceFile = at.getSourceFile();
    const file = this.#program.relative(sourceFile.fileName);
    const node = {
      id: this.nodes.length,
      kind,
      cat: this.#program.categoryOf(file),
      file,
      line: this.#program.lineOf(sourceFile, at.getStart(sourceFile)),
      lines: 0,
      name,
      container: container?.id ?? null,
      exported: false,
      flags: new Set(),
    };
    this.nodes.push(node);
    return node;
  }

  /** @type {(node: GraphNode, declaration: ts.Node) => void} */
  #attach(node, declaration) {
    const sourceFile = declaration.getSourceFile();
    const { lineOf } = this.#program;
    this.#byDeclaration.set(declaration, node);
    node.lines +=
      lineOf(sourceFile, declaration.end) -
      lineOf(sourceFile, declaration.getStart(sourceFile)) +
      1;
  }
}
