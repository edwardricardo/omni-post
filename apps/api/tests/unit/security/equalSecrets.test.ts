/**
 * @file equalSecrets.test.ts
 * @description Unit tests of the constant-time comparison of two secrets. The runtime's own
 *   comparison raises on buffers of different lengths, so a presented value of any length must be
 *   answered and never raise.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { equalSecrets } from "../../../src/security/equalSecrets.js";

const HELD = "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f";

describe("equalSecrets", () => {
  it("returns true for the same value", () => {
    expect(equalSecrets(HELD, `${HELD}`)).toBe(true);
  });

  it.each([
    ["differs in its first character", `1${HELD.slice(1)}`],
    ["differs in its last character", `${HELD.slice(0, -1)}0`],
    ["is a prefix of the held one", HELD.slice(0, -1)],
    ["continues the held one", `${HELD}0`],
    ["is empty", ""],
    ["has as many characters and more bytes", `${HELD.slice(0, -1)}\u00e9`],
  ])("returns false for a value that %s", (_how, presented) => {
    expect(equalSecrets(HELD, presented)).toBe(false);
  });
});
