/**
 * @file circuitBreakerC1bHardening.test.ts
 * @description C1b central-hardening tests for ExternalApiCircuitBreaker:
 *              - W-1: write operations partition circuit STATE per tenant (cacheEnabled:false
 *                stays uncached, but STATE is per-tenant so A's write failures never open B's
 *                write circuit).
 *              - W-2: a partition matches by whole key segment, so sibling operations that share a
 *                name prefix never bleed into each other.
 *              - S-2: an empty or whitespace-only discriminant is treated as ABSENT (fail-safe)
 *                on BOTH the L1 cache decision and the breaker STATE key.
 *
 *              Tier 0: no external services. Each test builds a fresh breaker with its own
 *              registry so opossum rolling counters never leak between tests.
 * @layer infrastructure
 */

import { describe, it, beforeEach, vi } from "vitest";
import assert from "node:assert/strict";
import client from "prom-client";
import { ExternalApiCircuitBreaker } from "../src/circuitBreaker.js";

/** Options that keep a breaker from opening on the happy path during a test. */
const LENIENT = {
  errorThresholdPercentage: 100,
  monitoringPeriod: 60_000,
  halfOpenRetries: 100,
  resetTimeout: 60_000,
  fallbackEnabled: false,
  maxRetries: 0,
} as const;

/** Options that open a breaker on the first failure (volumeThreshold 0, 100% > 1%). */
const OPEN_FAST = {
  errorThresholdPercentage: 1,
  maxRetries: 0,
  resetTimeout: 60_000,
  monitoringPeriod: 60_000,
  halfOpenRetries: 1,
  fallbackEnabled: false,
  cacheEnabled: false,
} as const;

const SVC = "c1b-svc";

/** The resident breaker partitions of one operation, as the pool-size gauge reports them. */
async function residentPartitions(registry: client.Registry, operation: string): Promise<number> {
  const samples = await poolSamples(registry);
  return samples.find(({ labels }) => labels.operation === operation)?.value ?? 0;
}

/** Every series of the pool-size gauge. */
async function poolSamples(registry: client.Registry) {
  const gauge = registry.getSingleMetric("circuit_breaker_pool_size");
  assert.ok(gauge, "the breaker registers its pool-size gauge");
  return (await gauge.get()).values;
}

/** Calls the operation with a succeeding function; false when the OPEN circuit refused to run it. */
async function runsThroughCircuit(
  cb: ExternalApiCircuitBreaker,
  operation: string,
  discriminant?: string
): Promise<boolean> {
  const probe = vi.fn(async (): Promise<string> => "ok");
  await cb
    .call(SVC, operation, probe, [], {
      ...OPEN_FAST,
      ...(discriminant !== undefined && { cacheKeyDiscriminant: discriminant }),
    })
    .catch((error: unknown) => {
      if ((error as { code?: string }).code !== "EOPENBREAKER") throw error;
    });
  return probe.mock.calls.length > 0;
}

beforeEach(() => {
  vi.clearAllMocks();
});

/* ──────────────────────────────────────────────────────────────────────
 * W-1: write operations partition circuit STATE per tenant
 * ────────────────────────────────────────────────────────────────────── */
describe("W-1: write ops partition circuit STATE per tenant", { concurrent: false }, () => {
  it("tenant A's write failures do not open tenant B's write circuit, and cache nothing", async () => {
    const cb = new ExternalApiCircuitBreaker(new client.Registry());
    const writeOp = "post-something"; // write verb; stays cacheEnabled:false
    const failingWrite = async (): Promise<string> => {
      throw new Error("provider write failed");
    };

    // 1. Tenant A trips its own write circuit OPEN.
    await assert.rejects(() =>
      cb.call(SVC, writeOp, failingWrite, [], {
        ...OPEN_FAST,
        cacheEnabled: false,
        cacheKeyDiscriminant: "wtenant-A",
      })
    );

    // 2. Do-not-regress: tenant A's next write is short-circuited by its OWN circuit.
    let aCalls = 0;
    const aWrite = async (): Promise<string> => {
      aCalls++;
      return "ok-A";
    };
    await assert.rejects(() =>
      cb.call(SVC, writeOp, aWrite, [], {
        ...OPEN_FAST,
        cacheEnabled: false,
        cacheKeyDiscriminant: "wtenant-A",
      })
    );
    assert.strictEqual(
      aCalls,
      0,
      "tenant A's write must stay short-circuited by its own OPEN circuit"
    );

    // 3. Tenant B (own discriminant) must NOT be short-circuited by A's failures.
    let bCalls = 0;
    const bWrite = async (): Promise<string> => {
      bCalls++;
      return "ok-B";
    };
    const bResult = await cb.call(SVC, writeOp, bWrite, [], {
      ...OPEN_FAST,
      cacheEnabled: false,
      cacheKeyDiscriminant: "wtenant-B",
    });
    assert.strictEqual(bCalls, 1, "tenant B's write must be attempted (not short-circuited by A)");
    assert.strictEqual(bResult, "ok-B");

    // 4. A cacheEnabled:false write never caches a payload (Fitness #25 posture intact).
    await cb.call(SVC, writeOp, bWrite, [], {
      ...OPEN_FAST,
      cacheEnabled: true,
      cacheTtl: 60_000,
      cacheKeyDiscriminant: "wtenant-B",
    });
    assert.strictEqual(bCalls, 2, "write op must not cache any payload");
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * W-2: an operation's partitions match by whole key segment  [MERGE-BLOCKING]
 * ────────────────────────────────────────────────────────────────────── */
describe("W-2: partitions match by whole key segment", { concurrent: false }, () => {
  it("prefix match does not bleed across sibling operations sharing a name prefix", async () => {
    const registry = new client.Registry();
    const cb = new ExternalApiCircuitBreaker(registry);
    const ok = async (): Promise<string> => "ok";
    const failing = async (): Promise<string> => {
      throw new Error("down");
    };

    // `get-post` and `get-post-comments` share a textual prefix but are distinct ops.
    await cb.call(SVC, "get-post-comments", ok, [], { ...LENIENT, cacheKeyDiscriminant: "A" });
    await assert.rejects(() =>
      cb.call(SVC, "get-post", failing, [], { ...OPEN_FAST, cacheKeyDiscriminant: "A" })
    );

    assert.strictEqual(
      await residentPartitions(registry, "get-post"),
      1,
      "the sibling op's partition must not count as one of get-post's"
    );
    assert.strictEqual(await runsThroughCircuit(cb, "get-post", "A"), false);
    assert.strictEqual(
      await runsThroughCircuit(cb, "get-post-comments", "A"),
      true,
      "sibling op sharing a name prefix must be unaffected"
    );
  });
});

/* ──────────────────────────────────────────────────────────────────────
 * S-2: empty / whitespace discriminant treated as absent (fail-safe)
 * ────────────────────────────────────────────────────────────────────── */
describe("S-2: blank discriminant is treated as absent", { concurrent: false }, () => {
  it("empty-string discriminant never shares an L1 cache entry across tenants", async () => {
    const cb = new ExternalApiCircuitBreaker(new client.Registry());
    const op = "s2-empty-op";
    const payloads = [
      { tenant: "A", secret: "A-token" },
      { tenant: "B", secret: "B-token" },
    ];
    let calls = 0;
    const fetchFresh = async (): Promise<{ tenant: string; secret: string }> => {
      const payload = payloads[calls] ?? { tenant: "?", secret: "?" };
      calls++;
      return payload;
    };
    const optsFor = () => ({
      cacheEnabled: true,
      cacheTtl: 60_000,
      cacheKeyDiscriminant: "",
      ...LENIENT,
    });

    const a = await cb.call(SVC, op, fetchFresh, [], optsFor());
    const b = await cb.call(SVC, op, fetchFresh, [], optsFor());

    assert.strictEqual(calls, 2, "empty discriminant must be treated as absent — B fetches fresh");
    assert.deepStrictEqual(a, { tenant: "A", secret: "A-token" });
    assert.deepStrictEqual(b, { tenant: "B", secret: "B-token" });
    assert.notStrictEqual(b.secret, "A-token");
  });

  it("whitespace-only discriminant does not create a blank STATE partition", async () => {
    const registry = new client.Registry();
    const cb = new ExternalApiCircuitBreaker(registry);
    const op = "s2-ws-op";
    const failing = async (): Promise<string> => {
      throw new Error("down");
    };

    await assert.rejects(() =>
      cb.call(SVC, op, failing, [], { ...OPEN_FAST, cacheKeyDiscriminant: "   " })
    );

    assert.strictEqual(
      await runsThroughCircuit(cb, op),
      false,
      "a blank discriminant shares the circuit of a call that carries none"
    );
    assert.strictEqual(
      await residentPartitions(registry, op),
      1,
      "no blank partition is ever created beside the shared one"
    );
  });
});
