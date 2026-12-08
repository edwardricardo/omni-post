// @ts-check
/**
 * @file script-entry.mjs
 * @description Whether a module runs as the process's entry point, so a command that exports its
 *   functions runs nothing when a suite or another command imports it. It imports nothing but
 *   Node's own modules.
 * @layer infrastructure
 */
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * @description Compares the script the process was started with to the module, both with their
 *   links resolved.
 * @param {string} moduleUrl The module's `import.meta.url`.
 * @returns {boolean} True when the process runs that module.
 */
export function isEntryPoint(moduleUrl) {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
