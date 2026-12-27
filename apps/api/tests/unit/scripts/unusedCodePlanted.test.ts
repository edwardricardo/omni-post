/**
 * @file unusedCodePlanted.test.ts
 * @description Holds the symbol graph and the sweep together to one table: the state of each
 *   declaration planted in the fixture tree `graph`, with the reason it has it. The table,
 *   `expected.tsv` beside the tree, is the list of ways code can be used that the two modules must
 *   tell apart, so a rule that moves in either turns its own row red.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  buildProgram,
  buildSymbolGraph,
  plantTree,
  type GraphNode as Node,
  type PlantedTree,
  type SymbolGraph as Graph,
} from "./unusedCodeTree.test-helpers.js";

const { sweepGraph } = (await import(
  path.join(REPO_ROOT, "scripts/testing/unused-code/sweep.mjs")
)) as {
  sweepGraph: (
    graph: Graph,
    operationFiles: readonly string[]
  ) => { dead: ReadonlyMap<number, string>; errors: readonly string[] };
};

const BUILD_LIMIT_MS = 60_000;
const OPERATION_FILE = "apps/api/scripts/planted/op-tool.ts";
const PRODUCTION = new Set(["prod", "infra", "next"]);

interface Row {
  readonly name: string;
  readonly container: string;
  readonly expect: string;
  readonly flag: string;
  readonly why: string;
}
const [, ...lines] = readFileSync(
  path.join(REPO_ROOT, "apps/api/tests/unit/scripts/fixtures/unused-code/graph/expected.tsv.txt"),
  "utf8"
)
  .trimEnd()
  .split("\n");
const ROWS: readonly Row[] = lines.map((line) => {
  const [name = "", container = "", expected = "", flag = "", why = ""] = line.split("\t");
  return { name, container, expect: expected, flag, why };
});

describe("the graph and the sweep over the planted tree", () => {
  let tree: PlantedTree;
  let graph: Graph;
  let dead: ReadonlyMap<number, string>;

  beforeAll(() => {
    tree = plantTree("graph");
    graph = buildSymbolGraph(buildProgram(tree.root));
    dead = sweepGraph(graph, [OPERATION_FILE]).dead;
  }, BUILD_LIMIT_MS);
  afterAll(() => tree.remove());

  /** The nodes a row names; a container written `@<file>` names the file of a top-level node. */
  const nodesOf = ({ name, container }: Row): Node[] =>
    graph.nodes.filter((node) => {
      if (node.name !== name || !node.file.includes("/planted/")) return false;
      if (container.startsWith("@")) {
        return node.container === null && path.basename(node.file) === container.slice(1);
      }
      const owner = node.container === null ? "" : graph.nodes[node.container]?.name;
      return owner === container;
    });
  const stateOf = (node: Node): string =>
    dead.get(node.id) ?? (PRODUCTION.has(node.cat) ? "live" : `out:${node.cat}`);

  /** What a row can say of a node beside its state; `untyped` is a read of its name on `any`. */
  const flagsOf = (node: Node): string[] => {
    const untyped = graph.untypedReads.some(
      ({ name, cat }) => name === node.name && cat !== "test"
    );
    return ["", ...node.flags, ...(untyped ? ["untyped"] : [])];
  };

  it("returns no error and reads the whole table", () => {
    expect(graph.errors).toEqual([]);
    expect(ROWS).toHaveLength(129);
  });

  it.each(ROWS)("returns $expect for $container $name when $why", (row) => {
    const [node, ...others] = nodesOf(row);
    expect(others).toEqual([]);
    if (node === undefined) throw new Error(`no planted node ${row.container} ${row.name}`);
    expect(row.expect === "test" ? node.cat : stateOf(node)).toBe(row.expect);
    expect(flagsOf(node)).toContain(row.flag);
  });
});
