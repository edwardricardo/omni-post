/**
 * @file scriptBeside.test-helpers.ts
 * @description Copies a script of the repository, and every module it reaches through relative
 *   static imports, into a scratch directory that stands for the repository's root, each placed as
 *   the repository places it, then writes the files a suite puts beside them. What to copy is read
 *   from the files themselves, so a module a script starts to import is copied with no list to
 *   keep. A package specifier is left to the resolution of the scratch directory. The suites of the
 *   dependency window's gate and of the red check run their command this way.
 * @layer infrastructure
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** A static `import` or `export ... from` of a relative specifier, which starts its line. */
const RELATIVE_IMPORT =
  /^(?:import|export)\b[^;]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']|^import\s*["'](\.{1,2}\/[^"']+)["']/gm;

/** The files a module's text imports by a relative static specifier, resolved from its own path. */
const relativeImportsOf = (file: string, text: string): string[] =>
  [...text.matchAll(RELATIVE_IMPORT)].flatMap((match) => {
    const specifier = match[1] ?? match[2];
    return specifier === undefined ? [] : [path.resolve(path.dirname(file), specifier)];
  });

/** What `scriptBeside` copies, where to, and what it writes beside the copy. */
export interface ScriptBeside {
  /** The repository's root. */
  readonly repoRoot: string;
  /** The script, by its absolute path inside the repository. */
  readonly script: string;
  /** The scratch directory that stands for the repository's root. */
  readonly into: string;
  /** Files written after the copy, by their path from the root; one may replace a copied file. */
  readonly beside?: Readonly<Record<string, string>>;
}

/**
 * @description Copies the script and the modules it reaches into `into`, then writes `beside`.
 * @param input - The repository, the script, the scratch root and the files to write beside it.
 * @returns The copy of the script's path.
 */
export const scriptBeside = ({ repoRoot, script, into, beside = {} }: ScriptBeside): string => {
  const pending = [script];
  const copied = new Set<string>();
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (copied.has(file)) continue;
    copied.add(file);
    const text = readFileSync(file, "utf8");
    const copy = path.join(into, path.relative(repoRoot, file));
    mkdirSync(path.dirname(copy), { recursive: true });
    writeFileSync(copy, text);
    pending.push(...relativeImportsOf(file, text));
  }
  for (const [file, text] of Object.entries(beside)) {
    const target = path.join(into, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return path.join(into, path.relative(repoRoot, script));
};
