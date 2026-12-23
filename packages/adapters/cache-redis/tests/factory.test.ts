/**
 * Cache factory tests
 * Tests the singleton factory pattern — no Redis connection made
 * because RedisCacheManager uses lazyConnect: true.
 * Tier 0: no DB, no Redis connectivity.
 *
 * @file factory.test.ts
 * @description Tests for createCacheManager()
 * @layer infrastructure
 */

import { describe, it, beforeAll, afterAll, beforeEach, expect } from "vitest";
import assert from "node:assert/strict";
import client from "prom-client";
import { createCacheManager, resetCacheManager } from "../src/factory.js";
import { RedisCacheManager } from "../src/cache-manager.js";

/** Closes the singleton through `createCacheManager`, which returns the one held, and forgets it. */
async function closeSingleton(): Promise<void> {
  await createCacheManager({ redisUrl: "redis://localhost:6379" }).close();
  resetCacheManager();
}

// Clear prom-client registry before module imports to avoid "Duplicated metrics" if any
// other file has already loaded metrics.ts in this process. Since each test file runs
// in its own process this is a safety measure only.
beforeAll(() => {
  client.register.clear();
});

afterAll(async () => {
  // Cleanup: close any manager created during tests and reset singleton
  await closeSingleton();
  client.register.clear();
});

describe("createCacheManager()", { concurrency: 1 }, () => {
  beforeEach(async () => {
    // Ensure a clean singleton state before each test
    await closeSingleton();
  });

  it("is idempotent — returns the SAME instance on repeated calls", () => {
    const mgr1 = createCacheManager({ redisUrl: "redis://localhost:6379" });
    const mgr2 = createCacheManager({ redisUrl: "redis://different-host:6379" });
    expect(mgr1).toBe(mgr2);
  });
});

describe("resetCacheManager()", { concurrency: 1 }, () => {
  beforeEach(async () => {
    await closeSingleton();
  });

  it("allows a new instance to be created after reset", async () => {
    const first = createCacheManager({ redisUrl: "redis://localhost:6379" });
    await first.close();
    resetCacheManager();

    const second = createCacheManager({ redisUrl: "redis://localhost:6379" });
    expect(first).not.toBe(second);
  });

  it("resetCacheManager() is safe to call multiple times", async () => {
    const first = createCacheManager({ redisUrl: "redis://localhost:6379" });
    await first.close();
    resetCacheManager();
    resetCacheManager();
    expect(createCacheManager({ redisUrl: "redis://localhost:6379" })).not.toBe(first);
  });
});

describe("RedisCacheManager — lazyConnect (no actual Redis needed)", { concurrency: 1 }, () => {
  let mgr: RedisCacheManager;

  beforeAll(async () => {
    await closeSingleton();
    mgr = createCacheManager({
      redisUrl: "redis://localhost:6379",
      keyPrefix: "test:",
      defaultTtl: 60,
      enableMetrics: false, // Avoid double-registration issues
    });
  });

  afterAll(async () => {
    await mgr.close();
    resetCacheManager();
  });

  it("close() resolves without error even when never connected", async () => {
    // A separate manager that was never connected should close cleanly.
    // We test with a fresh instance rather than the shared one.
    await mgr.close();
    resetCacheManager();

    const isolated = createCacheManager({ redisUrl: "redis://localhost:9999" });
    await assert.doesNotReject(() => isolated.close());
    resetCacheManager();
  });
});
