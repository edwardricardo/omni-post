// @ts-check
/**
 * @file failures.mjs
 * @description Collects the places the graph could not read. One failure costs one place and never
 *   the run, and none is silent: the gate refuses a graph that holds any.
 * @layer infrastructure
 */
import { siteOf } from "./edge-list.mjs";

/** @typedef {(node: import("typescript").Node, read: () => void) => void} Attempt */

/**
 * @description Makes the function that runs one reading and keeps its failure.
 * @param {import("../program.mjs").TreeProgram} program - The program that is read.
 * @param {string[]} errors - Receives `file:line: reason` for each reading that failed.
 * @returns {Attempt} The function.
 */
export const attemptsOver = (program, errors) => (node, read) => {
  try {
    read();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    errors.push(`${siteOf(program, node)}: ${reason}`);
  }
};
