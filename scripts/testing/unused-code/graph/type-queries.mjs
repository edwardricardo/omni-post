// @ts-check
/**
 * @file type-queries.mjs
 * @description The questions the symbol graph asks the type checker: which declarations stand
 *   behind a symbol, who owns a declaration, and which members of a name a type has.
 * @layer infrastructure
 */
import ts from "typescript";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */

/** Who owns a declaration: a file whose nodes are in the graph, the generated client, or a library. */
/** @typedef {"repo" | "generated" | "library"} Owner */

/** Types that name no member: whatever is read from them cannot be followed. */
export const OPAQUE = ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.Never;

/** The questions, over one program. */
export class TypeQueries {
  /** @type {TreeProgram} */
  #program;
  /** @type {Map<ts.SourceFile, Owner>} */
  #owners = new Map();

  /** @param {TreeProgram} program - The program that answers. */
  constructor(program) {
    this.#program = program;
  }

  /**
   * @method ownerOf
   * @description Who owns a declaration. A declaration file of the tree describes code that lives
   *   elsewhere, so it counts as a library.
   * @param {ts.Node} declaration - The declaration.
   * @returns {Owner} The owner.
   */
  ownerOf(declaration) {
    const sourceFile = declaration.getSourceFile();
    const known = this.#owners.get(sourceFile);
    if (known) return known;
    const category = this.#program.categoryOf(this.#program.relative(sourceFile.fileName));
    /** @type {Owner} */
    let owner = "repo";
    if (category === "generated") owner = "generated";
    else if (category === "decl" || category === "external") owner = "library";
    this.#owners.set(sourceFile, owner);
    return owner;
  }

  /**
   * @method declarationsOf
   * @description Every declaration behind a symbol. The member of a union or of a mapped type has
   *   one symbol per type it comes from.
   * @param {ts.Symbol | undefined} symbol - The symbol.
   * @returns {ts.Declaration[]} The declarations; none for no symbol.
   */
  declarationsOf(symbol) {
    if (!symbol) return [];
    return this.#program.checker
      .getRootSymbols(symbol)
      .flatMap(({ declarations }) => declarations ?? []);
  }

  /**
   * @method unaliased
   * @description The symbol an import or a re-export stands for.
   * @param {ts.Symbol} symbol - The symbol.
   * @returns {ts.Symbol} The symbol itself when it is no alias.
   */
  unaliased(symbol) {
    return symbol.flags & ts.SymbolFlags.Alias
      ? this.#program.checker.getAliasedSymbol(symbol)
      : symbol;
  }

  /**
   * @method propertiesNamed
   * @description The members of one name a type has: one per member of a union that has it.
   * @param {ts.Type | undefined} type - The type.
   * @param {string} name - The member's name.
   * @returns {ts.Symbol[]} The members.
   */
  propertiesNamed(type, name) {
    if (!type) return [];
    const { checker } = this.#program;
    return (type.isUnion() ? type.types : [type]).flatMap((part) => {
      if (part.flags & OPAQUE) return [];
      return checker.getPropertyOfType(checker.getApparentType(part), name) ?? [];
    });
  }

  /**
   * @method isFunctionTyped
   * @description Whether a property holds something that can be called.
   * @param {ts.Node} property - The property's declaration.
   * @returns {boolean} True when a member of its type has a call signature.
   */
  isFunctionTyped(property) {
    const type = this.#program.checker.getTypeAtLocation(property);
    return (type.isUnion() ? type.types : [type]).some(
      (part) => part.getCallSignatures().length > 0
    );
  }
}
