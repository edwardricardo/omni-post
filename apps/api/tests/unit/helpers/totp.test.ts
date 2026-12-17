/**
 * @file totp.test.ts
 * @description Holds the reference the second-factor suites sign in with to the vectors the RFCs
 *   publish: RFC 6238 appendix B for SHA-1, its eight digits cut to the last six.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { decodeBase32, totpCode } from "./totp.js";

/** The seed of both appendices, the ASCII text "12345678901234567890", in base32. */
const RFC_SEED = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("the second factor's reference", () => {
  it("decodes the seed of the RFCs", () => {
    expect(decodeBase32(RFC_SEED).toString("ascii")).toBe("12345678901234567890");
  });

  it.each([
    [59, "287082"],
    [1_111_111_109, "081804"],
    [1_111_111_111, "050471"],
    [1_234_567_890, "005924"],
    [2_000_000_000, "279037"],
    [20_000_000_000, "353130"],
  ])("gives the code RFC 6238 publishes for second %i", (seconds, code) => {
    expect(totpCode(RFC_SEED, seconds * 1000)).toBe(code);
  });
});
