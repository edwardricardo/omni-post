/**
 * @file terminalText.test.ts
 * @description Pins `scripts/testing/lib/terminal-text.mjs`, through which the dependency window's
 *   gate and the red check print text they did not write: `escapeControls` escapes every control
 *   character, the line and paragraph separators and the directional formatting characters of
 *   Unicode's Bidirectional Algorithm, and leaves every other character as it is; `firstLine` keeps
 *   the first line that holds text, cut at 200 characters.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

interface TerminalText {
  readonly escapeControls: (text: string) => string;
  readonly firstLine: (text: string) => string;
}

const { escapeControls, firstLine } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/terminal-text.mjs")
)) as TerminalText;

/** Every code point the module escapes beyond C0, DEL and C1. */
const REORDERING = Object.freeze([
  0x061c, 0x200e, 0x200f, 0x2028, 0x2029, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067,
  0x2068, 0x2069,
]);

const escaped = (code: number): string => `\\u${code.toString(16).padStart(4, "0")}`;

const makeText = (overrides: { readonly before?: string; readonly after?: string } = {}) => ({
  before: "name",
  after: "rest",
  ...overrides,
});

let text = makeText();

beforeEach(() => {
  text = makeText();
});

describe("escapeControls", () => {
  it("escapes the line and paragraph separators and every directional formatting character", () => {
    const raw = REORDERING.map(
      (code) => `${text.before}${String.fromCodePoint(code)}${text.after}`
    );

    const result = raw.map((line) => escapeControls(line));

    expect(result).toStrictEqual(
      REORDERING.map((code) => `${text.before}${escaped(code)}${text.after}`)
    );
  });

  it("escapes C0, DEL and C1 and keeps every other character, a right-to-left letter among them", () => {
    const raw = `${text.before}\u0000\n\t\u001b\u007f\u0085\u009f \u00e9 ש ✓ \u00a0${text.after}`;

    const result = escapeControls(raw);

    expect(result).toBe(
      `${text.before}\\u0000\\u000a\\u0009\\u001b\\u007f\\u0085\\u009f \u00e9 ש ✓ \u00a0${text.after}`
    );
  });
});

describe("firstLine", () => {
  it("keeps the first line that holds text, cut at 200 characters", () => {
    const raw = `\n   \n  ${"x".repeat(250)}  \nsecond line\n`;

    const result = firstLine(raw);

    expect(result).toBe(`${"x".repeat(200)}…`);
  });
});
