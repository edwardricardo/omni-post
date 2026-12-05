// @ts-check
/**
 * @file instants.mjs
 * @description Instants as the dependency window's gate and the red check read and write them:
 *   always UTC, an instant a file holds only in the form `Date.prototype.toISOString` writes, and an
 *   instant a flag gives only as a calendar instant ending in `Z`, so no time zone of the machine
 *   reads into either. It imports nothing.
 * @layer infrastructure
 */

/** One day, in milliseconds. */
export const DAY_MS = 24 * 60 * 60 * 1000;
/** The instant as `Date.prototype.toISOString` writes it, which every row and document holds. */
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** The instant `--instant` accepts: UTC always, so no time zone of the machine reads into it. */
const FLAG_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

/**
 * @description An instant in the form every row and document holds.
 * @param {number} instant Epoch milliseconds.
 * @returns {string} The instant as `toISOString` writes it.
 */
export function iso(instant) {
  return new Date(instant).toISOString();
}

/**
 * @description The UTC day of an instant.
 * @param {number} instant Epoch milliseconds.
 * @returns {string} `YYYY-MM-DD`.
 */
export function utcDay(instant) {
  return iso(instant).slice(0, "YYYY-MM-DD".length);
}

/**
 * @description The whole days from one instant to another, rounded down.
 * @param {number} from Epoch milliseconds.
 * @param {number} to Epoch milliseconds.
 * @returns {number}
 */
export function daysBetween(from, to) {
  return Math.floor((to - from) / DAY_MS);
}

/**
 * @description Reads an instant a row or a document holds.
 * @param {unknown} value
 * @returns {number | null} The instant in epoch milliseconds when it is written exactly as
 *   `toISOString` writes it; `null` otherwise.
 */
export function instantOf(value) {
  if (typeof value !== "string" || !ISO_INSTANT.test(value)) return null;
  const instant = Date.parse(value);
  return Number.isNaN(instant) || iso(instant) !== value ? null : instant;
}

/**
 * @description Reads the value of `--instant`.
 * @param {string} text
 * @returns {number | null} The instant in epoch milliseconds, or `null` when it is no calendar
 *   instant in UTC.
 */
export function flagInstant(text) {
  if (!FLAG_INSTANT.test(text)) return null;
  const instant = Date.parse(text);
  const seconds = "YYYY-MM-DDThh:mm:ss".length;
  return Number.isNaN(instant) || iso(instant).slice(0, seconds) !== text.slice(0, seconds)
    ? null
    : instant;
}
