// @ts-check
/**
 * @file references.mjs
 * @description Turns each name the code reads into edges: from the node that owns the place to the
 *   node the name stands for. The member of a type stands for the keys that fill it, a keyed
 *   container used other than by one key stands for all of its keys, and a namespace object used
 *   whole stands for every export of its module.
 *
 *   A member read on a receiver the checker cannot type has no target. Its name is kept instead, so
 *   the sweep never calls a method of that name unused on the graph's word alone.
 * @layer infrastructure
 */
import ts from "typescript";
import {
  accessEndingAt,
  argumentContext,
  isDeclarationName,
  referenceKind,
} from "./reference-shape.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./declarations.mjs").Declarations} Declarations */
/** @typedef {import("./edge-list.mjs").EdgeKind} EdgeKind */
/** @typedef {import("./edge-list.mjs").EdgeList} EdgeList */
/** @typedef {import("./node-index.mjs").GraphNode} GraphNode */
/** @typedef {import("./type-queries.mjs").TypeQueries} TypeQueries */
/** @typedef {Map<ts.Node, Set<GraphNode>>} FilledMembers */
/** @typedef {{ name: string, cat: string, count: number }} UntypedRead */

/** The most names a key's type can have and still be read as those members alone. */
const MOST_KEY_NAMES = 8;

/** @param {GraphNode} node */
const isTypeNode = ({ kind }) => kind === "interface" || kind === "type";

/** Reads the references of one program. */
export class ReferenceReader {
  /** @type {TreeProgram} */
  #program;
  /** @type {Declarations} */
  #declarations;
  /** @type {TypeQueries} */
  #types;
  /** @type {EdgeList} */
  #edges;
  /** @type {FilledMembers} */
  #filled;
  /** @type {Map<string, UntypedRead>} */
  #untyped = new Map();

  /**
   * @param {object} graph
   * @param {TreeProgram} graph.program - The program.
   * @param {Declarations} graph.declarations - Its nodes.
   * @param {TypeQueries} graph.types - The questions to its checker.
   * @param {EdgeList} graph.edges - Receives the edges.
   * @param {FilledMembers} graph.filled - The keys that fill each member of a declared type.
   */
  constructor({ program, declarations, types, edges, filled }) {
    this.#program = program;
    this.#declarations = declarations;
    this.#types = types;
    this.#edges = edges;
    this.#filled = filled;
  }

  /**
   * @method untypedReads
   * @description The names read on receivers the checker cannot type.
   * @returns {UntypedRead[]} One per name and category of the reading file.
   */
  untypedReads() {
    return [...this.#untyped.values()];
  }

  /**
   * @method identifier
   * @description Reads what an identifier refers to.
   * @param {ts.Identifier | ts.PrivateIdentifier} name - The identifier.
   */
  identifier(name) {
    const { checker } = this.#program;
    const { parent } = name;
    if (
      ts.isBindingElement(parent) &&
      ts.isObjectBindingPattern(parent.parent) &&
      (parent.propertyName ?? parent.name) === name
    ) {
      this.membersNamed(name, checker.getTypeAtLocation(parent.parent), name.text);
      return;
    }
    if (ts.isShorthandPropertyAssignment(parent) && parent.name === name) {
      this.symbol(name, checker.getShorthandAssignmentValueSymbol(parent), "value");
      return;
    }
    if (ts.isJsxAttribute(parent) && parent.name === name) {
      this.membersNamed(name, checker.getContextualType(parent.parent), name.text);
      return;
    }
    if (isDeclarationName(name)) return;
    const symbol = checker.getSymbolAtLocation(name);
    if (symbol) this.symbol(name, symbol, referenceKind(name));
    else if (ts.isPropertyAccessExpression(parent) && parent.name === name) {
      this.#noteUntyped(name, name.text);
    }
  }

  /**
   * @method elementAccess
   * @description Reads `object[key]`. A key whose type names it reaches those members alone, as
   *   `object.name` does; any other text key may reach every member; a number reaches none.
   * @param {ts.ElementAccessExpression} access - The access.
   */
  elementAccess(access) {
    const { checker } = this.#program;
    const key = access.argumentExpression;
    if (ts.isStringLiteralLike(key)) {
      const symbol = checker.getSymbolAtLocation(key);
      if (symbol) this.symbol(key, symbol, referenceKind(key));
      else this.#noteUntyped(key, key.text);
      return;
    }
    if (checker.getTypeAtLocation(key).flags & ts.TypeFlags.NumberLike) return;
    const members = this.#membersNamedByKey(access);
    if (members) {
      for (const member of members) this.symbol(key, member, referenceKind(key));
    } else this.#computedAccess(access);
  }

  /**
   * @method membersNamed
   * @description Reads the members of one name a type has, as code that runs.
   * @param {ts.Node} name - The place that names them.
   * @param {ts.Type | undefined} type - The type.
   * @param {string} member - The members' name.
   */
  membersNamed(name, type, member) {
    for (const symbol of this.#types.propertiesNamed(type, member)) {
      this.symbol(name, symbol, "value");
    }
  }

  /**
   * @method symbol
   * @description Adds the edges of one reference.
   * @param {ts.Node} name - The place that refers.
   * @param {ts.Symbol | undefined} symbol - What it refers to.
   * @param {"type" | "value"} kind - Whether the place names a type or runs.
   */
  symbol(name, symbol, kind) {
    const source = this.#declarations.index.ownerOf(name.parent);
    if (!symbol || !source) return;
    const context = argumentContext(name);
    /** @type {Set<GraphNode>} */
    const seen = new Set();
    for (const declaration of this.#types.declarationsOf(this.#types.unaliased(symbol))) {
      if (this.#types.ownerOf(declaration) !== "repo") continue;
      const { targets, as } = this.#targetsOf(declaration, kind);
      for (const target of targets) {
        if (target === source || seen.has(target)) continue;
        seen.add(target);
        const how = as === "value" ? this.#kindOfUse(target, name) : as;
        this.#edges.add(source, target, how, context, name);
        const isNamespace = target.kind === "module" && how === "value";
        if (isNamespace && ts.isSourceFile(declaration) && !this.#isReadByMember(name)) {
          this.#wholeNamespace(source, declaration, name);
        }
      }
    }
  }

  /**
   * @method exportOf
   * @description Adds the edge to one export of a module whose namespace may be read anywhere.
   * @param {GraphNode} source - The node that lets the namespace go.
   * @param {ts.Symbol} exported - The export.
   * @param {string} context - The rule that reaches it.
   * @param {ts.Node} at - The place.
   */
  exportOf(source, exported, context, at) {
    for (const declaration of this.#types.declarationsOf(exported)) {
      if (this.#types.ownerOf(declaration) !== "repo") continue;
      const target = this.#declarations.index.nodeOf(declaration);
      if (!target) continue;
      let kind = /** @type {EdgeKind} */ ("value");
      if (isTypeNode(target)) kind = "type";
      else if (this.#isContainer(target)) kind = "whole";
      this.#edges.add(source, target, kind, context, at);
    }
  }

  /**
   * The nodes a declaration stands for, and how a reference to it reaches them. A data member that
   * no key fills belongs to its type, and reading it runs nothing of the node that declares the type.
   * @param {ts.Declaration} declaration
   * @param {"type" | "value"} kind
   * @returns {{ targets: Iterable<GraphNode>, as: "type" | "value" | "fills" }}
   */
  #targetsOf(declaration, kind) {
    const { index } = this.#declarations;
    const own = index.nodeOf(declaration);
    if (own) return { targets: [own], as: kind };
    const keys = this.#filled.get(declaration);
    if (keys) return { targets: keys, as: kind === "type" ? "type" : "fills" };
    const owner = index.ownerOf(declaration.parent);
    const isTypeMember = ts.isPropertySignature(declaration) || ts.isMethodSignature(declaration);
    return { targets: owner ? [owner] : [], as: isTypeMember ? "type" : kind };
  }

  /** @type {(target: GraphNode, name: ts.Node) => EdgeKind} */
  #kindOfUse(target, name) {
    if (isTypeNode(target)) return "type";
    return this.#isContainer(target) && !this.#isReadByMember(name) ? "whole" : "value";
  }

  /** @param {GraphNode} node */
  #isContainer(node) {
    return node.kind === "enum" || this.#declarations.keyed.has(node);
  }

  /**
   * A re-exported name is an alias of the namespace and is left out: only what the module declares,
   * or brings with `export *`, is reached.
   * @type {(source: GraphNode, sourceFile: ts.SourceFile, at: ts.Node) => void}
   */
  #wholeNamespace(source, sourceFile, at) {
    const { checker } = this.#program;
    const moduleSymbol = checker.getSymbolAtLocation(sourceFile);
    if (!moduleSymbol) return;
    for (const exported of checker.getExportsOfModule(moduleSymbol)) {
      this.exportOf(source, exported, "ns-whole", at);
    }
  }

  /**
   * Whether the only thing done with a name is to read one member of it.
   * @param {ts.Node} name
   */
  #isReadByMember(name) {
    const access = accessEndingAt(name);
    const { parent } = access;
    if (ts.isPropertyAccessExpression(parent)) return parent.expression === access;
    if (!ts.isElementAccessExpression(parent) || parent.expression !== access) return false;
    const key = parent.argumentExpression;
    return (
      ts.isStringLiteralLike(key) || ts.isNumericLiteral(key) || !!this.#membersNamedByKey(parent)
    );
  }

  /**
   * The members an element access reaches when its key's type names them and the repository declares
   * every one. A mapped type (`Record<K, V>`) makes members the library declares: the access is then
   * read as a computed one, since no key can be told apart.
   * @param {ts.ElementAccessExpression} access
   * @returns {ts.Symbol[] | undefined}
   */
  #membersNamedByKey(access) {
    const names = this.#namesOfKey(access.argumentExpression);
    if (!names) return undefined;
    const type = this.#program.checker.getTypeAtLocation(access.expression);
    const members = names.map((name) =>
      this.#types.propertiesNamed(type, name).filter((symbol) => this.#isDeclaredHere(symbol))
    );
    return members.every((found) => found.length) ? members.flat() : undefined;
  }

  /** @param {ts.Symbol} symbol */
  #isDeclaredHere(symbol) {
    return this.#types
      .declarationsOf(symbol)
      .some(
        (declaration) =>
          this.#types.ownerOf(declaration) === "repo" &&
          this.#declarations.index.nodeOf(declaration) !== undefined
      );
  }

  /**
   * @param {ts.Expression} key
   * @returns {string[] | undefined} The names its type says it can take, when they are few.
   */
  #namesOfKey(key) {
    if (ts.isStringLiteralLike(key)) return undefined;
    const type = this.#program.checker.getTypeAtLocation(key);
    const parts = type.isUnion() ? type.types : [type];
    if (parts.length > MOST_KEY_NAMES) return undefined;
    const names = parts.flatMap((part) => (part.isStringLiteral() ? part.value : []));
    return names.length === parts.length ? names : undefined;
  }

  /** @param {ts.ElementAccessExpression} access */
  #computedAccess(access) {
    const { index, aliased, anonymous } = this.#declarations;
    const type = this.#program.checker.getTypeAtLocation(access.expression);
    const source = index.ownerOf(access);
    const declarations = (type.isUnion() ? type.types : [type]).flatMap(
      ({ symbol }) => /** @type {ts.Symbol | undefined} */ (symbol)?.declarations ?? []
    );
    for (const declaration of declarations) {
      if (this.#types.ownerOf(declaration) !== "repo") continue;
      // What is indexed is the literal's own members, never the node that happens to hold it.
      if (ts.isTypeLiteralNode(declaration) && !aliased.has(declaration)) {
        for (const member of anonymous.get(declaration) ?? []) {
          this.#edges.add(source, member, "value", "dyn", access);
        }
        continue;
      }
      const target = index.ownerOf(declaration);
      if (target && target.kind !== "module") this.#edges.add(source, target, "dyn", "", access);
    }
  }

  /** @type {(place: ts.Node, name: string) => void} */
  #noteUntyped(place, name) {
    const { categoryOf, relative } = this.#program;
    const cat = categoryOf(relative(place.getSourceFile().fileName));
    const key = `${cat}\t${name}`;
    const known = this.#untyped.get(key);
    if (known) known.count++;
    else this.#untyped.set(key, { name, cat, count: 1 });
  }
}
