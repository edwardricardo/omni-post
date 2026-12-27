// @ts-check
/**
 * @file pattern.mjs
 * @description The values a string expression can take, as the readers of the routes and of their
 *   callers hold them: a list of alternatives, each a text where a piece nothing could read is a
 *   hole. A hole matches any text inside its own segment of a path, so an unread piece widens what a
 *   call may name and never hides the call.
 * @layer infrastructure
 */

/** A piece nothing could read. No source text holds this character. */
export const HOLE = "\u0000";

/** The method of a call that may be any: the reading could not tell which. */
export const UNKNOWN_METHOD = "*";

/** The most alternatives one expression keeps, so that a product of unions stays bounded. */
export const MAX_ALTERNATIVES = 16;

/**
 * @description The distinct values of a list, in their first order.
 * @param {readonly string[]} values - The values.
 * @returns {string[]} Each value once.
 */
export const unique = (values) => [...new Set(values)];

/**
 * @description Every joining of a left value with a right one.
 * @param {readonly string[]} left - The values of the first piece.
 * @param {readonly string[]} right - The values of the piece after it.
 * @returns {string[] | undefined} The joined values; undefined past the bound.
 */
export function joinAlternatives(left, right) {
  if (left.length * right.length > MAX_ALTERNATIVES) return undefined;
  return left.flatMap((start) => right.map((end) => start + end));
}

/**
 * @description A text as a report shows it, each hole visible.
 * @param {string} text - A path or a piece of one.
 * @returns {string} The text with `${?}` for each hole.
 */
export const showHoles = (text) => text.replaceAll(HOLE, "${?}");
