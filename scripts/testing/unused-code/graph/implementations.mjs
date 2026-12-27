// @ts-check
/**
 * @file implementations.mjs
 * @description Links the member of a type to what implements it, where the code says so by name: a
 *   class that extends or implements, an interface that extends, and an object literal written where
 *   a type is expected. A call through the member then reaches each implementation of it.
 * @layer infrastructure
 */
import ts from "typescript";
import { symbolOf } from "./node-index.mjs";
import { memberName } from "./syntax.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./declarations.mjs").Declarations} Declarations */
/** @typedef {import("./edge-list.mjs").EdgeList} EdgeList */
/** @typedef {import("./failures.mjs").Attempt} Attempt */
/** @typedef {import("./node-index.mjs").GraphNode} GraphNode */
/** @typedef {import("./references.mjs").FilledMembers} FilledMembers */
/** @typedef {import("./structural-links.mjs").StructuralLinks} StructuralLinks */
/** @typedef {import("./type-queries.mjs").TypeQueries} TypeQueries */

/** Reads the implementations of one program. */
export class ImplementationReader {
  /** @type {TreeProgram} */
  #program;
  /** @type {Declarations} */
  #declarations;
  /** @type {TypeQueries} */
  #types;
  /** @type {EdgeList} */
  #edges;

  /**
   * @param {object} graph
   * @param {TreeProgram} graph.program - The program.
   * @param {Declarations} graph.declarations - Its nodes.
   * @param {TypeQueries} graph.types - The questions to its checker.
   * @param {EdgeList} graph.edges - Receives the edges.
   */
  constructor({ program, declarations, types, edges }) {
    this.#program = program;
    this.#declarations = declarations;
    this.#types = types;
    this.#edges = edges;
  }

  /**
   * @method link
   * @description Links one member to one that implements it. A member the repository does not own is
   *   called by code the graph does not hold, so its implementation is flagged instead.
   * @param {GraphNode} implementation - The member that implements.
   * @param {ts.Declaration} member - The member implemented.
   * @param {"heritage" | "struct"} rule - The rule that found them.
   * @param {ts.Node} at - The place that shows it.
   */
  link(implementation, member, rule, at) {
    if (this.#types.ownerOf(member) !== "repo") {
      implementation.flags.add("extern-impl");
      return;
    }
    const node = this.#declarations.index.nodeOf(member);
    if (!node || node.container === null) return;
    this.#edges.add(node, implementation, "impl", rule, at);
  }

  /**
   * @method classHeritage
   * @description Links the members of a class to those of each type it extends or implements.
   * @param {ts.ClassLikeDeclaration} declaration - The class.
   * @param {GraphNode} node - Its node.
   */
  classHeritage(declaration, node) {
    for (const clause of declaration.heritageClauses ?? []) {
      const isExtends = clause.token === ts.SyntaxKind.ExtendsKeyword;
      for (const base of clause.types) {
        const instance = this.#program.checker.getTypeAtLocation(base);
        const constructor = isExtends ? this.#constructorOf(base, node) : undefined;
        for (const member of declaration.members) {
          const own = this.#memberNode(member);
          if (!own || own.flags.has("private")) continue;
          this.#linkNamed(own, own.flags.has("static") ? constructor : instance, member);
        }
        if (!isExtends) this.#inherited(declaration, instance, base);
      }
    }
  }

  /**
   * @method interfaceHeritage
   * @description Links the members of an interface to those of each interface it extends.
   * @param {ts.InterfaceDeclaration} declaration - The interface.
   */
  interfaceHeritage(declaration) {
    for (const base of (declaration.heritageClauses ?? []).flatMap(({ types }) => types)) {
      const type = this.#program.checker.getTypeAtLocation(base);
      for (const member of declaration.members) {
        const own = this.#memberNode(member);
        if (own) this.#linkNamed(own, type, member);
      }
    }
  }

  /**
   * @method objectLiteral
   * @description Links the properties of an object literal to the members of the type its place
   *   expects. A key that is a node implements the member; any other property only supplies it.
   * @param {ts.ObjectLiteralExpression} literal - The object literal.
   * @param {StructuralLinks} structure - Links what the properties hold.
   */
  objectLiteral(literal, structure) {
    const { checker } = this.#program;
    const expected = checker.getContextualType(literal);
    if (!expected) return;
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) {
        structure.link(checker.getTypeAtLocation(property.expression), expected);
        continue;
      }
      const name = memberName(property.name);
      if (name === undefined || ts.isComputedPropertyName(property.name)) continue;
      for (const member of this.#types.propertiesNamed(expected, name)) {
        this.#property(property, member);
        if (ts.isShorthandPropertyAssignment(property)) {
          structure.link(
            checker.getTypeAtLocation(property.name),
            checker.getTypeOfSymbolAtLocation(member, property)
          );
        }
      }
    }
  }

  /** @type {(property: Exclude<ts.ObjectLiteralElementLike, ts.SpreadAssignment>, member: ts.Symbol) => void} */
  #property(property, member) {
    const { index } = this.#declarations;
    const key = index.nodeOf(property);
    for (const declaration of this.#types.declarationsOf(member)) {
      if (declaration === property) continue;
      const owner = this.#types.ownerOf(declaration);
      if (owner === "library") key?.flags.add("extern-impl");
      if (owner !== "repo") continue;
      const node = index.nodeOf(declaration);
      if (!node) continue;
      if (key) this.#edges.add(node, key, "impl", "objlit", property.name);
      else if (node.kind === "port-method") {
        this.#edges.add(index.ownerOf(property), node, "provide", "", property.name);
      }
    }
  }

  /**
   * The type of the class a class extends, whose members are the statics. A base no file of the
   * repository declares is flagged: its library may call what overrides it.
   * @type {(base: ts.ExpressionWithTypeArguments, node: GraphNode) => ts.Type | undefined}
   */
  #constructorOf(base, node) {
    const { checker } = this.#program;
    const symbol = checker.getSymbolAtLocation(base.expression);
    if (!symbol) return undefined;
    const isOwn = (symbol.declarations ?? []).some(
      (declaration) => this.#types.ownerOf(declaration) === "repo"
    );
    if (!isOwn) node.flags.add("extern-base");
    return checker.getTypeOfSymbolAtLocation(symbol, base.expression);
  }

  /**
   * `class Child extends Base implements Port`: a member of the port the class does not declare is
   * implemented by the one it inherits.
   * @type {(declaration: ts.ClassLikeDeclaration, port: ts.Type, at: ts.Node) => void}
   */
  #inherited(declaration, port, at) {
    const { checker } = this.#program;
    const symbol = symbolOf(declaration);
    if (!symbol) return;
    const type = checker.getDeclaredTypeOfSymbol(symbol);
    const own = new Set(declaration.members.map(({ name }) => memberName(name)));
    for (const member of checker.getPropertiesOfType(port)) {
      if (own.has(member.name)) continue;
      const inherited = checker.getPropertyOfType(type, member.name);
      for (const implementation of this.#types.declarationsOf(inherited)) {
        const node = this.#declarations.index.nodeOf(implementation);
        if (!node || node.container === null || node.flags.has("private")) continue;
        for (const target of this.#types.declarationsOf(member)) {
          if (target !== implementation) this.link(node, target, "heritage", at);
        }
      }
    }
  }

  /** @type {(own: GraphNode, type: ts.Type | undefined, member: ts.Declaration) => void} */
  #linkNamed(own, type, member) {
    for (const symbol of this.#types.propertiesNamed(type, own.name)) {
      for (const declaration of this.#types.declarationsOf(symbol)) {
        if (declaration !== member) this.link(own, declaration, "heritage", member);
      }
    }
  }

  /**
   * @param {ts.Declaration} member
   * @returns {GraphNode | undefined} Its node, when it has one as a member.
   */
  #memberNode(member) {
    const node = this.#declarations.index.nodeOf(member);
    return node?.container == null ? undefined : node;
  }
}

/**
 * @description The keys that fill each data member of a declared type. In
 *   `const CONFIG: Config = { timeout: 5 }` a read of `CONFIG.timeout` resolves to the member of
 *   `Config` and never to the key, so the key stands for the member it fills.
 * @param {object} graph
 * @param {TreeProgram} graph.program - The program.
 * @param {Declarations} graph.declarations - Its nodes.
 * @param {TypeQueries} graph.types - The questions to its checker.
 * @param {Attempt} attempt - Runs the reading of one object literal.
 * @returns {FilledMembers} The keys by the member they fill.
 */
export function membersFilledByKeys({ program, declarations, types }, attempt) {
  /** @type {FilledMembers} */
  const filled = new Map();
  const { index, tables } = declarations;

  /** @type {(property: ts.ObjectLiteralElementLike, declared: ts.Type) => void} */
  const readKey = (property, declared) => {
    const key = index.nodeOf(property);
    if (!key || !property.name || ts.isComputedPropertyName(property.name)) return;
    const members = types
      .propertiesNamed(declared, key.name)
      .flatMap((symbol) => types.declarationsOf(symbol));
    for (const member of members) {
      if (index.nodeOf(member) || types.ownerOf(member) !== "repo") continue;
      filled.set(member, (filled.get(member) ?? new Set()).add(key));
    }
  };

  for (const table of tables) {
    attempt(table, () => {
      const declared = program.checker.getContextualType(table);
      if (declared) table.properties.forEach((property) => readKey(property, declared));
    });
  }
  return filled;
}
