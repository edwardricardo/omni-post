// @ts-check
/**
 * @file ambient-imports.mjs
 * @description Reads a declaration file whose `declare module "x" { ... }` blocks hold imports.
 *   TypeScript does not permit an import inside a module augmentation (TS2667) and drops it silently
 *   under `skipLibCheck`, so every member the block types with that import becomes `any` and nothing
 *   that reads it can be followed. The imports are read as if they stood at the end of the file.
 * @layer infrastructure
 */

const MODULE_DECLARATION = /declare module ["']/;
const INDENTED_IMPORT = /^([ \t]+)(import\s+(?:type\s+)?[^;]*?\sfrom\s+["'][^"']+["'];?)/gm;

/**
 * @description Moves the indented imports of a declaration file to its end, leaving blanks in their
 *   place so no line number moves.
 * @param {string} text - The declaration file's source.
 * @returns {string | undefined} The rewritten source, or undefined when nothing had to move.
 */
export function hoistAmbientImports(text) {
  if (!MODULE_DECLARATION.test(text)) return undefined;
  /** @type {string[]} */
  const hoisted = [];
  const blanked = text.replace(INDENTED_IMPORT, (_match, indent, statement) => {
    hoisted.push(statement.replace(/\s+/g, " "));
    return indent + statement.replace(/[^\n]/g, " ");
  });
  return hoisted.length ? `${blanked}\n${hoisted.join("\n")}\n` : undefined;
}
