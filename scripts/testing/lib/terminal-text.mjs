// @ts-check
/**
 * @file terminal-text.mjs
 * @description Text a command did not write (a flag, a file, a report, what another program or
 *   GitHub printed) made fit for one line of that command's output: every character that could act
 *   on the terminal, start a line or reorder what a reader sees is escaped, what another program
 *   printed is cut to its first line, and a failure is named by its code. The dependency window's
 *   gate and the red check print through it. It imports nothing but the issue reminder's
 *   `fieldsOf`, so a command that loads no package can use it.
 * @layer infrastructure
 */
import { fieldsOf } from "./issue-reminder.mjs";

/** How much of a line another program printed is passed on, so one line never floods the log. */
const LINE_LIMIT = 200;

/**
 * Characters that are no control character of C0 or C1 and still change what a reader sees. U+2028
 * LINE SEPARATOR and U+2029 PARAGRAPH SEPARATOR end a line (The Unicode Standard, "Newline
 * Guidelines", https://www.unicode.org/versions/latest/). The others are
 * the directional formatting characters of Unicode's Bidirectional Algorithm (UAX #9,
 * https://www.unicode.org/reports/tr9/, §2 "Directional Formatting Characters"): ALM U+061C, LRM
 * U+200E and RLM U+200F (§2.6), LRE, RLE, PDF, LRO and RLO U+202A to U+202E (§2.1 to §2.3), and
 * LRI, RLI, FSI and PDI U+2066 to U+2069 (§2.4, §2.5), the characters that reorder the text a
 * reviewer reads in the Trojan Source attack (https://trojansource.codes/, CVE-2021-42574).
 */
const REORDERING = new Set([
  0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067,
  0x2068, 0x2069,
]);

/**
 * @description Writes every control character (C0, DEL and C1), every line or paragraph separator
 *   and every directional formatting character as `\u` and four hexadecimal digits, so text a flag,
 *   a file or another program carries can reach a line of output and never act on the terminal
 *   that shows it, start a line of its own or reorder what is read.
 * @param {string} text
 * @returns {string} The text with those characters escaped.
 */
export function escapeControls(text) {
  return [...text]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      const control = code < 0x20 || (code >= 0x7f && code <= 0x9f) || REORDERING.has(code);
      return control ? `\\u${code.toString(16).padStart(4, "0")}` : character;
    })
    .join("");
}

/**
 * @description The first line of what another program printed that holds text.
 * @param {string} text What another program printed.
 * @returns {string} That line, trimmed and cut at `LINE_LIMIT` characters; empty when it printed
 *   none.
 */
export function firstLine(text) {
  const line =
    text
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";
  return line.length > LINE_LIMIT ? `${line.slice(0, LINE_LIMIT)}…` : line;
}

/**
 * @description The name of a failure, for a line of output.
 * @param {unknown} error
 * @returns {string} The error's `code` (`ENOENT`, `EISDIR`) when it carries one, else its message.
 */
export function codeOf(error) {
  if (error instanceof Error && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * @description Why a call of GitHub's CLI failed, in one line.
 * @param {unknown} error What the runner of `createGh` threw.
 * @returns {string} The first line `gh` printed on stderr, else its exit status, else the first
 *   line of the error's own message.
 */
export function ghFailure(error) {
  const { stderr, status } = fieldsOf(error);
  const said = typeof stderr === "string" ? firstLine(stderr) : "";
  if (said !== "") return said;
  if (typeof status === "number") return `gh exited ${String(status)}`;
  return firstLine(error instanceof Error ? error.message : String(error));
}
