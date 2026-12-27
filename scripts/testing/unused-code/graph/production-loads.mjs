// @ts-check
/**
 * @file production-loads.mjs
 * @description Gives production's category to the files it loads whose name or folder says test or
 *   tooling: what runs in a deployable is its code, whatever it is called. Only a load counts. A
 *   reference can reach the key of a test through a declared member the key fills, and that loads
 *   nothing.
 * @layer infrastructure
 */
import { categoryOfPlace, isDeployed } from "./file-categories.mjs";

/** @typedef {import("./edge-list.mjs").GraphEdge} GraphEdge */
/** @typedef {import("./node-index.mjs").GraphNode} GraphNode */

/**
 * @description Changes the category of every node of such a file and flags it, until no loaded file
 *   is left: a file taken in may load others.
 * @param {readonly GraphNode[]} nodes - The nodes, by id.
 * @param {readonly GraphEdge[]} edges - The edges.
 */
export function adoptLoadedFiles(nodes, edges) {
  const loads = edges.filter(({ kind }) => kind === "import");
  /** @type {Map<string, GraphNode[]>} */
  const byFile = new Map();
  for (const node of nodes) {
    const siblings = byFile.get(node.file);
    if (siblings) siblings.push(node);
    else byFile.set(node.file, [node]);
  }

  /** @param {GraphEdge} load */
  const adopt = ({ src, dst }) => {
    const [loader, loaded] = [nodes[src], nodes[dst]];
    if (!loader || !loaded || !isDeployed(loader.cat)) return false;
    if (loaded.cat !== "test" && loaded.cat !== "tooling") return false;
    const flag = `${loaded.cat}-named`;
    const place = categoryOfPlace(loaded.file);
    const category = isDeployed(place) ? place : loader.cat;
    for (const node of byFile.get(loaded.file) ?? []) {
      node.cat = category;
      node.flags.add(flag);
    }
    return true;
  };
  let adopted = 0;
  do adopted = loads.filter(adopt).length;
  while (adopted > 0);
}
