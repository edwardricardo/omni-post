// @ts-check
/**
 * @file window-history.mjs
 * @description The layout of the weekly dependency window's history, which the window's gate
 *   writes and judges and the red check reads for the day of its latest row: the directory, and the
 *   name of a row's file, which carries the UTC day of the row's instant. It imports nothing.
 * @layer infrastructure
 */

/** The dependency window's history, relative to the root. */
export const HISTORY = "scripts/testing/dependency-window-history";
/**
 * A row's file name: `<YYYY-MM-DD>-window.json`, or `-window-<n>.json` from 2 on when the day
 * already holds one; the first group is the day.
 */
export const ROW_NAME = /^(\d{4}-\d{2}-\d{2})-window(?:-[2-9]|-[1-9]\d+)?\.json$/;
/** `ROW_NAME` as a line that refuses a name writes it. */
export const ROW_NAME_FORM = "<YYYY-MM-DD>-window[-<n>].json";

/**
 * @description The day a row's file name carries.
 * @param {string} name A file name.
 * @returns {string | null} `YYYY-MM-DD` as the name writes it, or `null` when it is no row's name.
 */
export function rowDay(name) {
  return ROW_NAME.exec(name)?.[1] ?? null;
}
