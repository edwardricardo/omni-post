/**
 * @file unusedCodeTree.test-helpers.ts
 * @description Plants a small repository in a temporary directory for the suites of the unused-code
 *   gate: a fixture tree whose sources carry a `.txt` suffix and whose `src` directories are written
 *   `source`, so no tool of this repository reads them as code, copied with both undone, plus the
 *   files a case adds or replaces. The
 *   temporary tree links to this repository's `node_modules`, so a program built over it finds the
 *   type libraries. It also gives the suites the gate's program and symbol graph with their types,
 *   because a literal import of an untyped `.mjs` would be an implicit any.
 * @layer infrastructure
 */
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type ts from "typescript";
import { findMonorepoRoot } from "@packages/vitest-shared";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, "fixtures", "unused-code");
const SUFFIX = ".txt";
/** A path of the planted tree, as the fixture writes it. */
const written = (file: string): string => file.replaceAll(/(^|\/)src(?=\/)/g, "$1source");

/**
 * @description The text a fixture tree holds for a file.
 * @param fixture - The fixture's directory under `fixtures/unused-code`.
 * @param file - The file's path in the planted tree.
 * @returns Its text, or nothing when the fixture does not hold it.
 */
export const fixtureTextOf = (fixture: string, file: string): string => {
  try {
    return readFileSync(path.join(FIXTURES, fixture, `${written(file)}${SUFFIX}`), "utf8");
  } catch {
    return "";
  }
};

/** This repository's root, where the modules under test live. */
export const REPO_ROOT = findMonorepoRoot(HERE);

/** The program over a tree, as `program.mjs` returns it. */
export interface TreeProgram {
  readonly ts: typeof ts;
  readonly tree: string;
  readonly program: ts.Program;
  readonly checker: ts.TypeChecker;
  readonly repoFiles: readonly ts.SourceFile[];
  readonly categoryOf: (file: string) => string;
  readonly relative: (fileName: string) => string;
  readonly lineOf: (sourceFile: ts.SourceFile, position: number) => number;
  readonly unresolvedImports: readonly { specifier: string; cat: string; count: number }[];
  readonly errors: readonly string[];
}

/** A declaration of the symbol graph. */
export interface GraphNode {
  readonly id: number;
  readonly kind: string;
  readonly cat: string;
  readonly file: string;
  readonly line: number;
  readonly lines: number;
  readonly name: string;
  readonly container: number | null;
  readonly exported: boolean;
  readonly flags: ReadonlySet<string>;
}

/** A reference of the symbol graph. */
export interface GraphEdge {
  readonly src: number;
  readonly dst: number;
  readonly kind: string;
  readonly ctx: string;
  readonly count: number;
  readonly site: string;
}

/** The symbol graph, as `symbol-graph.mjs` returns it. */
export interface SymbolGraph {
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
  readonly untypedReads: readonly { name: string; cat: string; count: number }[];
  readonly dynamicLoads: readonly unknown[];
  readonly unresolvedImports: readonly { specifier: string; cat: string; count: number }[];
  readonly errors: readonly string[];
}

const GATE_MODULES = path.join(REPO_ROOT, "scripts/testing/unused-code");
export const { buildProgram } = (await import(path.join(GATE_MODULES, "program.mjs"))) as {
  buildProgram: (root: string) => TreeProgram;
};
export const { buildSymbolGraph } = (await import(path.join(GATE_MODULES, "symbol-graph.mjs"))) as {
  buildSymbolGraph: (program: TreeProgram) => SymbolGraph;
};

/** A planted tree and the way to remove it. */
export interface PlantedTree {
  /** The tree's root, with its links resolved. */
  readonly root: string;
  /** Removes the tree; the linked `node_modules` stays. */
  readonly remove: () => void;
}

/**
 * @description Copies a fixture tree to a temporary directory and writes the extra files over it.
 * @param fixture - The fixture's directory under `fixtures/unused-code`.
 * @param extra - Files to add, to replace or, with `null`, to leave out, by their path from the root.
 * @returns The planted tree.
 */
export const plantTree = (
  fixture: string,
  extra: Readonly<Record<string, string | null>> = {}
): PlantedTree => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "unused-code-")));
  cpSync(path.join(FIXTURES, fixture), root, { recursive: true });
  const entries = readdirSync(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(SUFFIX)) continue;
    const planted = path.join(entry.parentPath, entry.name);
    renameSync(planted, planted.slice(0, -SUFFIX.length));
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name !== "source") continue;
    renameSync(path.join(entry.parentPath, entry.name), path.join(entry.parentPath, "src"));
  }
  for (const [file, text] of Object.entries(extra)) {
    const target = path.join(root, file);
    if (text === null) {
      rmSync(target);
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(root, "node_modules"), "dir");
  return { root, remove: () => rmSync(root, { recursive: true, force: true }) };
};
