// @ts-check
/**
 * @file token-seam.mjs
 * @description Links what a dependency container builds to the port it is resolved as. The factory
 *   registered under a token and the `resolve<Port>(TOKEN)` that reads it share nothing but the
 *   token, so no type ever shows that the one flows into the other. Only the calls of code a
 *   deployable runs are read: a test that registers a double wires nothing.
 * @layer infrastructure
 */
import ts from "typescript";
import { isDeployed } from "./file-categories.mjs";

/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./failures.mjs").Attempt} Attempt */
/** @typedef {import("./structural-links.mjs").StructuralLinks} StructuralLinks */
/** @typedef {import("./type-queries.mjs").TypeQueries} TypeQueries */

/**
 * @typedef {object} Token
 * @property {{ type: ts.Type, at: ts.Node }[]} built - What each registration builds.
 * @property {ts.Type[]} ports - What each resolution reads it as.
 */

const REGISTRATIONS = new Set(["register", "registerInstance"]);
const RESOLUTIONS = new Set(["resolve", "tryResolve"]);

/** The registrations and resolutions of one program, by token. */
export class TokenSeam {
  /** @type {TreeProgram} */
  #program;
  /** @type {TypeQueries} */
  #types;
  /** @type {Map<ts.Symbol, Token>} */
  #tokens = new Map();

  /**
   * @param {TreeProgram} program - The program.
   * @param {TypeQueries} types - The questions to its checker.
   */
  constructor(program, types) {
    this.#program = program;
    this.#types = types;
  }

  /**
   * @method note
   * @description Keeps what a call says of a token; any other call is left alone.
   * @param {ts.CallExpression} call - The call.
   */
  note(call) {
    if (!ts.isPropertyAccessExpression(call.expression)) return;
    const method = call.expression.name.text;
    const isRegistration = REGISTRATIONS.has(method);
    if (!isRegistration && !RESOLUTIONS.has(method)) return;
    const { categoryOf, relative, checker } = this.#program;
    if (!isDeployed(categoryOf(relative(call.getSourceFile().fileName)))) return;
    const [name, value] = call.arguments;
    const symbol = name && this.#tokenOf(name);
    if (!symbol) return;

    const token = this.#tokens.get(symbol) ?? { built: [], ports: [] };
    this.#tokens.set(symbol, token);
    if (isRegistration) {
      const type = value && this.#builtBy(method, value);
      if (type) token.built.push({ type, at: call });
    } else if (call.typeArguments?.[0]) {
      token.ports.push(checker.getTypeFromTypeNode(call.typeArguments[0]));
    }
  }

  /**
   * @method link
   * @description Links what every token builds to each port it is resolved as.
   * @param {StructuralLinks} structure - Links the two types.
   * @param {Attempt} attempt - Runs one registration's links.
   */
  link(structure, attempt) {
    for (const { built, ports } of this.#tokens.values()) {
      for (const { type, at } of built) {
        attempt(at, () => {
          for (const port of ports) structure.link(type, port, at);
        });
      }
    }
  }

  /** @param {ts.Expression} name */
  #tokenOf(name) {
    const symbol = this.#program.checker.getSymbolAtLocation(name);
    return symbol && this.#types.unaliased(symbol);
  }

  /** @type {(method: string, value: ts.Expression) => ts.Type | undefined} */
  #builtBy(method, value) {
    const type = this.#program.checker.getTypeAtLocation(value);
    return method === "registerInstance" ? type : type.getCallSignatures()[0]?.getReturnType();
  }
}
