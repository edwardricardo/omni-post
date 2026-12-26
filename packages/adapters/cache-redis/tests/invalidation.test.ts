/**
 * CacheInvalidationManager tests
 * Pure unit tests — Redis is mocked with an in-memory Map.
 * No real Redis connection required. Tier 0.
 *
 * @file invalidation.test.ts
 * @description Tests for CacheInvalidationManager: invalidation by tag and by pattern
 * @layer infrastructure
 */

import { describe, it, afterAll, expect, vi } from "vitest";
import { CacheInvalidationManager } from "../src/invalidation.js";
import { L1CacheManager } from "../src/l1-cache.js";
import type { InternalCacheStats, CacheItem } from "../src/types.js";

// ── In-memory Redis mock ──────────────────────────────────────────────────────

class FakeRedis {
  private store = new Map<string, string>();
  private sets = new Map<string, Set<string>>();
  private pipelineOps: Array<() => void> = [];

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async set(key: string, value: string, _ex?: string, _ttl?: number): Promise<void> {
    this.store.set(key, value);
  }

  async del(...keys: string[]): Promise<number> {
    let count = 0;
    for (const key of keys) {
      if (this.store.delete(key) || this.sets.delete(key)) count++;
    }
    return count;
  }

  async keys(pattern: string): Promise<string[]> {
    // Simple glob: replace * with .* for matching
    const regex = new RegExp("^" + pattern.replace(/\*/g, ".*") + "$");
    return [...this.store.keys(), ...this.sets.keys()].filter((k) => regex.test(k));
  }

  async smembers(key: string): Promise<string[]> {
    return [...(this.sets.get(key) ?? [])];
  }

  async sadd(key: string, ...values: string[]): Promise<number> {
    if (!this.sets.has(key)) this.sets.set(key, new Set());
    const set = this.sets.get(key)!;
    let added = 0;
    for (const v of values) {
      if (!set.has(v)) {
        set.add(v);
        added++;
      }
    }
    return added;
  }

  async exists(key: string): Promise<number> {
    return this.store.has(key) || this.sets.has(key) ? 1 : 0;
  }

  // Test helper: direct store inspection
  _storeHas(key: string): boolean {
    return this.store.has(key) || this.sets.has(key);
  }

  _setHas(setKey: string, member: string): boolean {
    return this.sets.get(setKey)?.has(member) ?? false;
  }
}

// ── Test helpers ──────────────────────────────────────────────────────────────

function makeStats(): InternalCacheStats {
  return { l1Hits: 0, l2Hits: 0, totalHits: 0, totalMisses: 0, evictions: 0, warmups: 0 };
}

function makeItem<T>(data: T, tags: string[] = []): CacheItem<T> {
  const now = Date.now();
  return {
    data,
    metadata: { createdAt: now, expiresAt: now + 60_000, version: "1.0.0", tags, hitCount: 0 },
  };
}

function makeManager() {
  const redis = new FakeRedis();
  const l1 = new L1CacheManager(makeStats());
  const manager = new CacheInvalidationManager(redis as any, l1, "cache:");
  return { redis, l1, manager };
}

// ── Tests ─────────────────────────────────────────────────────────────────────

afterAll(() => {
  vi.restoreAllMocks();
});

describe("CacheInvalidationManager — invalidateByTag", { concurrency: 1 }, () => {
  it("invalidates L1 entries by tag", async () => {
    const { manager, l1 } = makeManager();

    // Populate L1 with tagged entries
    l1.set("post:1", makeItem("data1", ["posts"]));
    l1.set("post:2", makeItem("data2", ["posts"]));

    const result = await manager.invalidateByTag("posts");
    expect(result.ok).toBe(true);

    // L1 entries should be gone
    expect(l1.get("post:1")).toBe(undefined);
    expect(l1.get("post:2")).toBe(undefined);
  });

  it("includes Redis tag members in deletion", async () => {
    const { manager, redis } = makeManager();

    // Put a key in Redis's tag set (simulating another process's cache entry)
    await redis.sadd("tag:posts", "post:99");
    // Also put the actual value in Redis
    await redis.set("post:99", "value");

    const result = await manager.invalidateByTag("posts");
    expect(result.ok).toBe(true);

    // The tag set should be cleaned up
    const remaining = await redis.smembers("tag:posts");
    // "tag:posts" itself was deleted
    expect(remaining).toEqual([]);
  });

  it("returns ok(0) when tag has no associated keys", async () => {
    const { manager } = makeManager();
    const result = await manager.invalidateByTag("empty-tag");
    expect(result.ok).toBe(true);
  });

  it("returns err(CACHE_ERROR) when Redis throws", async () => {
    const redis = new FakeRedis();
    // Override smembers to throw
    (redis as any).smembers = async () => {
      throw new Error("Redis connection refused");
    };

    const l1 = new L1CacheManager(makeStats());
    const manager = new CacheInvalidationManager(redis as any, l1, "cache:");

    const result = await manager.invalidateByTag("any-tag");
    expect(result.ok).toBe(false);
    expect((result as any).error).toBe("CACHE_ERROR");
  });
});

describe("CacheInvalidationManager — invalidateByPattern", { concurrency: 1 }, () => {
  it("deletes all Redis keys matching the pattern", async () => {
    const { manager, redis } = makeManager();
    await redis.set("post:1", "v1");
    await redis.set("post:2", "v2");
    await redis.set("user:1", "u1");

    const result = await manager.invalidateByPattern("post:*");
    expect(result.ok).toBe(true);
    expect((result as any).value).toBe(2);

    // post keys should be gone
    expect(await redis.get("post:1")).toBe(null);
    expect(await redis.get("post:2")).toBe(null);
    // user key should survive
    expect(await redis.get("user:1")).toBe("u1");
  });

  it("removes corresponding L1 entries for matched keys", async () => {
    const { manager, redis, l1 } = makeManager();

    const prefixedKey = "cache:post:1";
    await redis.set(prefixedKey, "v");
    l1.set("post:1", makeItem("data")); // L1 key without prefix

    const result = await manager.invalidateByPattern("cache:post:*");
    expect(result.ok).toBe(true);

    // L1 should have "post:1" removed (key with prefix stripped: "cache:" removed)
    expect(l1.get("post:1")).toBe(undefined);
  });

  it("returns ok(0) when no keys match pattern", async () => {
    const { manager } = makeManager();
    const result = await manager.invalidateByPattern("nonexistent:*");
    expect(result.ok).toBe(true);
    expect((result as any).value).toBe(0);
  });

  it("returns err(CACHE_ERROR) when Redis throws", async () => {
    const redis = new FakeRedis();
    (redis as any).keys = async () => {
      throw new Error("Redis error");
    };

    const l1 = new L1CacheManager(makeStats());
    const manager = new CacheInvalidationManager(redis as any, l1, "cache:");

    const result = await manager.invalidateByPattern("*");
    expect(result.ok).toBe(false);
    expect((result as any).error).toBe("CACHE_ERROR");
  });
});
