// @ts-check
/**
 * @file structural-links.mjs
 * @description Links members by the shape of two types. A value of one type that flows into a slot
 *   of another implements every member the slot names, with no `implements` clause to say so; the
 *   same holds, slot by slot, for what the two types hold inside: the values of a `Record` or an
 *   array, the arguments of a generic, the properties of one name, and what a function returns or a
 *   constructor builds.
 * @layer infrastructure
 */
import ts from "typescript";
import { OPAQUE } from "./type-queries.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./declarations.mjs").Declarations} Declarations */
/** @typedef {import("./implementations.mjs").ImplementationReader} ImplementationReader */
/** @typedef {import("./type-queries.mjs").TypeQueries} TypeQueries */

/** @typedef {{ name: string, declarations: ts.Declaration[] }} MemberOfNode */

/** How many levels inside two types their slots are still compared. */
const DEEPEST = 4;
/** A type with more properties than this is a library's surface (the DOM), never a port. */
const WIDEST = 80;

const PRIMITIVE =
  ts.TypeFlags.StringLike |
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.EnumLike |
  ts.TypeFlags.ESSymbolLike |
  ts.TypeFlags.VoidLike |
  ts.TypeFlags.Null;

/**
 * @description Whether a type has no member that can be implemented.
 * @param {ts.Type} type - The type.
 * @returns {boolean} True for a primitive and for a type the checker cannot see into.
 */
export const isMemberless = (type) => (type.flags & (OPAQUE | PRIMITIVE)) !== 0;

/** Links pairs of types, each pair once. */
export class StructuralLinks {
  /** @type {TreeProgram} */
  #program;
  /** @type {Declarations} */
  #declarations;
  /** @type {TypeQueries} */
  #types;
  /** @type {ImplementationReader} */
  #implementations;
  /** @type {Map<ts.Type, Set<ts.Type>>} */
  #linked = new Map();
  /** @type {Map<ts.Type, MemberOfNode[]>} */
  #members = new Map();

  /**
   * @param {object} graph
   * @param {TreeProgram} graph.program - The program.
   * @param {Declarations} graph.declarations - Its nodes.
   * @param {TypeQueries} graph.types - The questions to its checker.
   * @param {ImplementationReader} graph.implementations - Links one member to another.
   */
  constructor({ program, declarations, types, implementations }) {
    this.#program = program;
    this.#declarations = declarations;
    this.#types = types;
    this.#implementations = implementations;
  }

  /**
   * @method link
   * @description Links the members of a value's type to those of the slot it flows into.
   * @param {ts.Type | undefined} source - The value's type.
   * @param {ts.Type | undefined} slot - The slot's type.
   * @param {ts.Node} [at] - The place; each member's own declaration when there is none.
   * @param {number} [depth] - How many levels inside the first pair this one is.
   */
  link(source, slot, at, depth = 0) {
    if (!source || !slot || source === slot || depth > DEEPEST) return;
    if (isMemberless(source) || isMemberless(slot)) return;
    if (source.isUnion()) {
      for (const part of source.types) this.link(part, slot, at, depth);
      return;
    }
    if (slot.isUnion()) {
      for (const part of slot.types) this.link(source, part, at, depth);
      return;
    }
    const target =
      slot.flags & ts.TypeFlags.TypeParameter
        ? this.#program.checker.getBaseConstraintOfType(slot)
        : slot;
    if (!target || !this.#isNewPair(source, target)) return;
    this.#linkMembers(source, target, at);
    if (depth < DEEPEST) this.#linkInside(source, target, at, depth + 1);
  }

  /** @type {(source: ts.Type, target: ts.Type) => boolean} */
  #isNewPair(source, target) {
    const targets = this.#linked.get(source) ?? new Set();
    if (targets.has(target)) return false;
    this.#linked.set(source, targets.add(target));
    return true;
  }

  /** @type {(source: ts.Type, target: ts.Type, at: ts.Node | undefined) => void} */
  #linkMembers(source, target, at) {
    for (const { name, declarations } of this.#membersOf(source)) {
      const targets = this.#types
        .propertiesNamed(target, name)
        .flatMap((symbol) => this.#types.declarationsOf(symbol));
      for (const member of targets) {
        if (declarations.includes(member)) continue;
        for (const declaration of declarations) {
          const node = this.#declarations.index.nodeOf(declaration);
          if (node) this.#implementations.link(node, member, "struct", at ?? declaration);
        }
      }
    }
  }

  /**
   * The members of a type that are nodes of the graph.
   * @param {ts.Type} type
   * @returns {MemberOfNode[]}
   */
  #membersOf(type) {
    const known = this.#members.get(type);
    if (known) return known;
    const { checker } = this.#program;
    const members = checker
      .getPropertiesOfType(checker.getApparentType(type))
      .map((symbol) => ({
        name: symbol.name,
        declarations: this.#types
          .declarationsOf(symbol)
          .filter((declaration) => this.#isMemberNode(declaration)),
      }))
      .filter(({ declarations }) => declarations.length);
    this.#members.set(type, members);
    return members;
  }

  /** @param {ts.Declaration} declaration */
  #isMemberNode(declaration) {
    const container = this.#declarations.index.nodeOf(declaration)?.container ?? null;
    return container !== null && this.#types.ownerOf(declaration) === "repo";
  }

  /** @type {(source: ts.Type, target: ts.Type, at: ts.Node | undefined, depth: number) => void} */
  #linkInside(source, target, at, depth) {
    const { checker } = this.#program;
    const from = checker.getApparentType(source);
    const into = checker.getApparentType(target);
    this.#linkIndexed(from, into, at, depth);

    const [given, expected] = [this.#argumentsOf(source), this.#argumentsOf(target)];
    if (given.length === expected.length) {
      given.forEach((argument, position) => this.link(argument, expected[position], at, depth));
    }

    const slots = checker.getPropertiesOfType(into);
    for (const slot of slots.length <= WIDEST ? slots : []) {
      const property = checker.getPropertyOfType(from, slot.name);
      if (!property || property === slot) continue;
      this.link(checker.getTypeOfSymbol(property), checker.getTypeOfSymbol(slot), at, depth);
    }

    this.#linkResults(source.getCallSignatures(), target.getCallSignatures(), at, depth);
    this.#linkResults(source.getConstructSignatures(), target.getConstructSignatures(), at, depth);
  }

  /**
   * What an index signature holds. A type with no index signature of its own fills a text one with
   * each of its properties.
   * @type {(from: ts.Type, into: ts.Type, at: ts.Node | undefined, depth: number) => void}
   */
  #linkIndexed(from, into, at, depth) {
    const { checker } = this.#program;
    for (const kind of [ts.IndexKind.String, ts.IndexKind.Number]) {
      const slot = checker.getIndexTypeOfType(into, kind);
      if (!slot) continue;
      const held = checker.getIndexTypeOfType(from, kind);
      if (held) this.link(held, slot, at, depth);
      else if (kind === ts.IndexKind.String) {
        for (const property of checker.getPropertiesOfType(from).slice(0, WIDEST)) {
          this.link(checker.getTypeOfSymbol(property), slot, at, depth);
        }
      }
    }
  }

  /** @type {(source: readonly ts.Signature[], target: readonly ts.Signature[], at: ts.Node | undefined, depth: number) => void} */
  #linkResults([given], [expected], at, depth) {
    if (given && expected) this.link(given.getReturnType(), expected.getReturnType(), at, depth);
  }

  /**
   * @param {ts.Type} type
   * @returns {readonly ts.Type[]} The arguments of a generic, or of the alias that names the type.
   */
  #argumentsOf(type) {
    const { objectFlags } = /** @type {ts.ObjectType} */ (type);
    return objectFlags & ts.ObjectFlags.Reference
      ? this.#program.checker.getTypeArguments(/** @type {ts.TypeReference} */ (type))
      : (type.aliasTypeArguments ?? []);
  }
}
