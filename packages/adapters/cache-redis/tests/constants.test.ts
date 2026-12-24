/**
 * Constants tests
 * Pure unit tests for the CacheTTL constants — zero external deps.
 * Tier 0: no DB, no Redis, no network.
 *
 * @file constants.test.ts
 * @description Tests for CacheTTL
 * @layer infrastructure
 */

import { describe, it, expect } from "vitest";
import { CacheTTL } from "../src/constants.js";

describe("CacheTTL", { concurrency: 1 }, () => {
  it("SHORT is 300 seconds (5 minutes)", () => {
    expect(CacheTTL.SHORT).toBe(300);
  });

  it("MEDIUM is 1800 seconds (30 minutes)", () => {
    expect(CacheTTL.MEDIUM).toBe(1800);
  });

  it("LONG is 3600 seconds (1 hour)", () => {
    expect(CacheTTL.LONG).toBe(3600);
  });

  it("WEEK is 604800 seconds (7 days)", () => {
    expect(CacheTTL.WEEK).toBe(604800);
  });

  it("TTL values are ordered SHORT < MEDIUM < LONG < WEEK", () => {
    expect(CacheTTL.SHORT).toBeLessThan(CacheTTL.MEDIUM);
    expect(CacheTTL.MEDIUM).toBeLessThan(CacheTTL.LONG);
    expect(CacheTTL.LONG).toBeLessThan(CacheTTL.WEEK);
  });
});
