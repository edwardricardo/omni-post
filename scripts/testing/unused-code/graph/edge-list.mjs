// @ts-check
/**
 * @file edge-list.mjs
 * @description The edges of the symbol graph: one per source, target, kind and context, with how
 *   many places make it and the first of them.
 * @layer infrastructure
 */

/** @typedef {import("typescript").Node} SyntaxNode */
/** @typedef {import("../program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./node-index.mjs").GraphNode} GraphNode */

/**
 * @typedef {"value" | "type" | "whole" | "dyn" | "import" | "reexport" | "impl" | "provide" | "fills"} EdgeKind
 */

/**
 * @typedef {object} GraphEdge
 * @property {number} src - The node that refers.
 * @property {number} dst - The node referred to.
 * @property {EdgeKind} kind - How.
 * @property {string} ctx - The call it is an argument of (`name#index`), or the rule that made it.
 * @property {number} count - How many places make it.
 * @property {string} site - The first of them, `file:line`.
 */

/**
 * @description Where a node of the code is.
 * @param {TreeProgram} program - The program it belongs to.
 * @param {SyntaxNode} node - The node.
 * @returns {string} `file:line`, the file from the tree's root.
 */
export function siteOf(program, node) {
  const sourceFile = node.getSourceFile();
  const line = program.lineOf(sourceFile, node.getStart(sourceFile));
  return `${program.relative(sourceFile.fileName)}:${line}`;
}

/** The edges, in the order they were first made. */
export class EdgeList {
  /** @type {TreeProgram} */
  #program;
  /** @type {Map<string, GraphEdge>} */
  #edges = new Map();

  /** @param {TreeProgram} program - The program the edges come from. */
  constructor(program) {
    this.#program = program;
  }

  /**
   * @method add
   * @description Adds an edge, or counts one more place of an edge already there. A node's reference
   *   to itself is no edge: recursion gives a function no caller.
   * @param {GraphNode | undefined} source - The node that refers.
   * @param {GraphNode} target - The node referred to.
   * @param {EdgeKind} kind - How.
   * @param {string} ctx - The context; empty for none.
   * @param {SyntaxNode} at - The place.
   */
  add(source, target, kind, ctx, at) {
    if (!source || source === target) return;
    const key = `${source.id}\t${target.id}\t${kind}\t${ctx}`;
    const known = this.#edges.get(key);
    if (known) known.count++;
    else {
      this.#edges.set(key, {
        src: source.id,
        dst: target.id,
        kind,
        ctx,
        count: 1,
        site: siteOf(this.#program, at),
      });
    }
  }

  /**
   * @method all
   * @description Every edge.
   * @returns {GraphEdge[]} The edges, in the order they were first made.
   */
  all() {
    return [...this.#edges.values()];
  }
}
