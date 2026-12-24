/**
 * API Response Caching Tests
 *
 * Tests the cache middleware, decorators, and configuration
 *
 * @file cache.integration.test.ts
 * @description Tests for API Response Caching
 * @layer infrastructure
 */

import { describe, it, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { FastifyInstance } from "fastify";
import type { PrismaClient } from "@infra/prisma";
import type { CachePort, CacheWriteOptions } from "@ports/core";
import { until } from "@packages/vitest-shared/determinism";
import { createApp } from "../src/index.js";
import { RedisCacheManager } from "@adapters/cache-redis";
import { TOKENS } from "../src/infrastructure/container/types.js";
import { createCaseScope } from "./integration/helpers/caseScope.js";
import {
  makeMemberFixtures,
  memberBearerOf,
  type MemberFixtures,
} from "./integration/helpers/memberFixtures.js";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";
import {
  getCacheConfig,
  getInvalidationTags,
  generateApiCacheKey,
} from "../src/lib/cache/cacheConfig.js";

/** Hosts that name this machine; any other Redis may hold data that is not the suite's. */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

/**
 * @method assertDisposableRedis
 * @description Refuses to run the suite against a Redis on another machine. `flush()` below empties
 *   the whole database behind REDIS_URL before every case, so a shared server's data (a development
 *   stack's sessions, caches and queued jobs) would be wiped by one local run.
 * @param url - The REDIS_URL the app under test will connect to
 * @returns Nothing; throws naming the host when it is not this machine
 */
function assertDisposableRedis(url: string | undefined): void {
  const host = new URL(url ?? "redis://localhost:6379").hostname;
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(
      `cache.integration.test.ts empties its Redis database before every case, and REDIS_URL points at "${host}", ` +
        "which is not this machine. Point REDIS_URL at a local Redis (see .env.test.example)."
    );
  }
}

/**
 * @method recordCacheWrites
 * @description Makes the cache port hand every write it starts to `pending` as well. The
 *   auto-cache middleware stores a MISS without awaiting the write, and the write fills the
 *   in-process layer first and the Redis entry and its tag index after: a tag invalidated
 *   before the write finishes can be written back under it, so a case waits for the write
 *   itself before its next step.
 * @param cachePort - The port the middleware writes through
 * @param pending - Receives the promise of each write the port starts
 * @returns Nothing; the port's `set` is replaced on this instance only
 */
function recordCacheWrites(cachePort: CachePort, pending: Promise<void>[]): void {
  const write = cachePort.set.bind(cachePort);
  cachePort.set = <T>(key: string, value: T, options?: CacheWriteOptions): Promise<void> => {
    const written = write(key, value, options);
    pending.push(written);
    return written;
  };
}

/**
 * @method closeApp
 * @description Closes an app the suite built. A failed close is written to stderr instead of
 *   failing the hook, so a cleanup error neither fails the case that is running nor hides that
 *   case's own result.
 * @param target - The app to close
 * @param which - Names the app in the stderr line
 * @returns Nothing; resolves once the close has finished or failed
 */
async function closeApp(target: FastifyInstance, which: string): Promise<void> {
  try {
    await target.close();
  } catch (error: unknown) {
    console.error(
      `cache.integration.test.ts: closing ${which} failed: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

describe("API Response Caching", { concurrency: 1 }, () => {
  let app: FastifyInstance;
  let cacheManager: RedisCacheManager;
  /** The background cache writes started since the case last waited for them. */
  const pendingCacheWrites: Promise<void>[] = [];
  /** The app the running case's own beforeEach assigned; undefined until it does. */
  let ownedApp: FastifyInstance | undefined;
  /**
   * node:test stops waiting for a hook at its timeout but lets the hook run on, so a beforeEach
   * whose createApp() returns after the timeout would otherwise assign the shared app and empty
   * Redis in the middle of a later case.
   */
  const caseScope = createCaseScope();

  let prisma: PrismaClient;
  let members: MemberFixtures;
  let accountId: string | undefined;
  /**
   * Customer Bearer header for cache-behavior tests that hit auth-gated GET routes
   * (`/posts`). The `/posts` cache key varies by `header:authorization`, so each account
   * gets its own entry, and one token for the whole suite exercises MISS/HIT/invalidation
   * deterministically (same token → same key) while `requireClientAuth` returns 200.
   */
  let AUTH_HEADER: string;

  before(async () => {
    prisma = createSeedPrismaClient();
    members = makeMemberFixtures(prisma);
    const account = await prisma.account.create({
      data: { email: `cache-suite-${randomUUID()}@test.invalid`, name: "Cache Suite Account" },
    });
    accountId = account.id;
    AUTH_HEADER = memberBearerOf(await members.create(account.id));
  });

  after(async () => {
    await members.remove();
    if (accountId !== undefined) {
      await prisma.account.deleteMany({ where: { id: accountId } });
    }
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    const caseToken = caseScope.enter();
    assertDisposableRedis(process.env.REDIS_URL);
    const built = await createApp();
    if (!caseScope.owns(caseToken)) {
      // This case already ended: the app it built belongs to no case, so it is closed untouched.
      await closeApp(built, "an app built for a case that had already ended");
      return;
    }
    app = built;
    ownedApp = built;
    // Resolve the concrete RedisCacheManager from the DI container — the app
    // decorates only `cache` (the CachePort); the concrete manager (with
    // `flush`/`getStats`/`invalidateByTag`) is resolved from the container,
    // mirroring how ops tooling (cacheStatsRoutes) obtains it.
    const container = app.container;
    assert.ok(container, "DI container should be decorated on the app");
    cacheManager = container.resolve<RedisCacheManager>(TOKENS.RedisCacheManager);
    // Each app builds its own container, so the port recorded here is this case's.
    pendingCacheWrites.length = 0;
    recordCacheWrites(container.resolve<CachePort>(TOKENS.CachePort), pendingCacheWrites);
    // Clear cache before each test
    await cacheManager.flush();
  });

  afterEach(async () => {
    // Ended first, so a beforeEach of this case that timed out sees the case is over when it returns.
    caseScope.leave();
    // A write still in flight would land in Redis after the next case's flush.
    await Promise.all(pendingCacheWrites.splice(0));
    // When this case's beforeEach never assigned an app, `app` still holds the previous case's,
    // which that case's afterEach already closed.
    const caseApp = ownedApp;
    ownedApp = undefined;
    if (caseApp) {
      await closeApp(caseApp, "the case's app");
    }
  });

  /**
   * @method waitForCacheWrite
   * @description Waits until every background cache write started since the last call has
   *   finished, and fails when none was started: the case expects the request before it to
   *   have stored a MISS.
   * @returns Nothing; resolves once those writes have finished
   */
  const waitForCacheWrite = async (): Promise<void> => {
    assert.ok(pendingCacheWrites.length > 0, "the MISS before this wait started no cache write");
    await Promise.all(pendingCacheWrites.splice(0));
  };

  describe("Cache Configuration", () => {
    it("should have cache config for provider endpoints", () => {
      const config = getCacheConfig("GET", "/providers");
      assert.ok(config, "Cache config should be defined");
      assert.equal(config?.enabled, true, "Cache should be enabled");
      assert.equal(config?.ttl, 3600, "TTL should be 1 hour");
      assert.ok(config?.tags?.includes("providers"), "Should have providers tag");
    });

    it("should have cache config for analytics endpoints", () => {
      const config = getCacheConfig("GET", "/analytics/dashboard");
      assert.ok(config, "Cache config should be defined");
      assert.equal(config?.enabled, true, "Cache should be enabled");
      assert.equal(config?.ttl, 300, "TTL should be 5 minutes");
      assert.ok(config?.tags?.includes("analytics"), "Should have analytics tag");
    });

    it("should return undefined for unconfigured routes", () => {
      const config = getCacheConfig("GET", "/nonexistent");
      assert.equal(config, undefined, "Should return undefined for unconfigured routes");
    });

    it("should not cache POST/PUT/DELETE by default", () => {
      const config = getCacheConfig("POST", "/providers");
      assert.equal(config, undefined, "Should not cache POST by default");
    });
  });

  describe("Cache Invalidation Rules", () => {
    it("should have invalidation rules for post mutations", () => {
      const tags = getInvalidationTags("POST", "/posts");
      assert.ok(tags.includes("posts"), "Should include posts tag");
      assert.ok(tags.includes("dashboard"), "Should include dashboard tag");
      assert.ok(tags.includes("analytics"), "Should include analytics tag");
    });

    it("should have invalidation rules for template mutations", () => {
      const tags = getInvalidationTags("PUT", "/templates/:id");
      assert.ok(tags.includes("templates"), "Should include templates tag");
    });

    it("should have invalidation rules for project mutations", () => {
      // Keyed to the spelling projectRoutes.ts registers (`:projectId`, not
      // `:id`): the runtime looks tags up by the registered route, so the old
      // `/projects/:id` key this test used to assert matched nothing and
      // invalidated nothing. cacheRouteCoverage pins key<->route at boot.
      const tags = getInvalidationTags("DELETE", "/projects/:projectId");
      assert.ok(tags.includes("projects"), "Should include projects tag");
      assert.ok(tags.includes("posts"), "Should include posts tag");
      assert.ok(tags.includes("dashboard"), "Should include dashboard tag");
    });
  });

  describe("Cache Key Generation", () => {
    it("should generate unique keys based on route", () => {
      const key1 = generateApiCacheKey("GET", "/providers", {}, {}, {});
      const key2 = generateApiCacheKey("GET", "/templates", {}, {}, {});

      assert.notEqual(key1, key2, "Keys should be unique for different routes");
      assert.ok(key1.includes("providers"), "Key should contain route path");
      assert.ok(key2.includes("templates"), "Key should contain route path");
    });

    it("should vary cache by query parameters", () => {
      const key1 = generateApiCacheKey("GET", "/posts", {}, { projectId: "123", limit: "10" }, {});
      const key2 = generateApiCacheKey("GET", "/posts", {}, { projectId: "456", limit: "20" }, {});

      assert.notEqual(key1, key2, "Keys should vary by query parameters");
    });

    it("should vary cache by path parameters", () => {
      const key1 = generateApiCacheKey("GET", "/posts/:id", { id: "x" }, {}, {});
      const key2 = generateApiCacheKey("GET", "/posts/:id", { id: "instagram" }, {}, {});

      assert.notEqual(key1, key2, "Keys should vary by path parameters");
    });

    it("should vary cache by user ID", () => {
      const key1 = generateApiCacheKey("GET", "/users/me", {}, {}, {}, "user1");
      const key2 = generateApiCacheKey("GET", "/users/me", {}, {}, {}, "user2");

      assert.notEqual(key1, key2, "Keys should vary by user ID");
      assert.ok(key1.includes("user1"), "Key should include user ID");
      assert.ok(key2.includes("user2"), "Key should include user ID");
    });
  });

  describe("Cache Hit/Miss Behavior", () => {
    it("should return cache MISS on first request", async () => {
      const response = await app.inject({
        method: "GET",
        url: "/providers",
      });

      assert.equal(response.statusCode, 200, "Should return 200 status");
      assert.equal(response.headers["x-cache"], "MISS", "Should be a cache MISS");
      assert.ok(response.headers["x-cache-key"], "Should have cache key header");
    });

    it("should return cache HIT on second request", async () => {
      // First request - cache miss
      const response1 = await app.inject({
        method: "GET",
        url: "/providers",
      });

      assert.equal(response1.headers["x-cache"], "MISS", "First request should be cache MISS");

      await waitForCacheWrite();

      // Second request - cache hit
      const response2 = await app.inject({
        method: "GET",
        url: "/providers",
      });

      assert.equal(response2.statusCode, 200, "Should return 200 status");
      assert.equal(response2.headers["x-cache"], "HIT", "Second request should be cache HIT");

      // Data should be identical
      assert.deepEqual(response2.json(), response1.json(), "Data should be identical");
    });

    it("should have different cache for different query parameters", async () => {
      // Use status query param (valid enum values) to vary cache keys.
      // `/posts` sits behind requireClientAuth — supply a Bearer so the route
      // returns 200 and the cache headers are emitted.
      const response1 = await app.inject({
        method: "GET",
        url: "/posts?status=DRAFT",
        headers: { authorization: AUTH_HEADER },
      });

      const response2 = await app.inject({
        method: "GET",
        url: "/posts?status=PUBLISHED",
        headers: { authorization: AUTH_HEADER },
      });

      // Both should be cache misses (different cache keys)
      assert.equal(response1.headers["x-cache"], "MISS", "Should be cache MISS");
      assert.equal(response2.headers["x-cache"], "MISS", "Should be cache MISS");

      // Cache keys should be different
      assert.notEqual(
        response1.headers["x-cache-key"],
        response2.headers["x-cache-key"],
        "Cache keys should be different"
      );
    });
  });

  describe("Cache Invalidation", { concurrency: 1 }, () => {
    it("should invalidate cache after tag invalidation", async () => {
      // First GET request - cache miss
      const getResponse1 = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      assert.equal(getResponse1.headers["x-cache"], "MISS", "Should be cache MISS");
      await waitForCacheWrite();

      // Second GET request - cache hit
      const getResponse2 = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      assert.equal(getResponse2.headers["x-cache"], "HIT", "Should be cache HIT");

      // Directly invalidate "posts" cache tag
      await cacheManager.invalidateByTag("posts");

      // GET request after invalidation - cache miss again
      const getResponse3 = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      assert.equal(
        getResponse3.headers["x-cache"],
        "MISS",
        "Should be cache MISS after tag invalidation"
      );
    });

    it("should invalidate cache by provider tag", async () => {
      // Cache providers endpoint
      const getResponse1 = await app.inject({
        method: "GET",
        url: "/providers",
      });
      assert.equal(getResponse1.headers["x-cache"], "MISS", "Should be cache MISS");
      await waitForCacheWrite();

      const getResponse2 = await app.inject({
        method: "GET",
        url: "/providers",
      });
      assert.equal(getResponse2.headers["x-cache"], "HIT", "Should be cache HIT");

      // Invalidate "providers" tag directly
      await cacheManager.invalidateByTag("providers");

      // Cache should be invalidated
      const getResponse3 = await app.inject({
        method: "GET",
        url: "/providers",
      });
      assert.equal(
        getResponse3.headers["x-cache"],
        "MISS",
        "Should be cache MISS after tag invalidation"
      );
    });

    it("should invalidate only the matching tag, not unrelated caches", async () => {
      // Cache both providers and posts (with waits to ensure fire-and-forget completes)
      await app.inject({ method: "GET", url: "/providers" });
      await waitForCacheWrite();
      await app.inject({ method: "GET", url: "/posts", headers: { authorization: AUTH_HEADER } });
      await waitForCacheWrite();

      const providerRes = await app.inject({ method: "GET", url: "/providers" });
      const postsRes = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      assert.equal(providerRes.headers["x-cache"], "HIT", "providers should be HIT");
      assert.equal(postsRes.headers["x-cache"], "HIT", "posts should be HIT");

      // Only invalidate "posts" tag
      await cacheManager.invalidateByTag("posts");

      // providers cache should still be HIT
      const providerResAfter = await app.inject({ method: "GET", url: "/providers" });
      assert.equal(providerResAfter.headers["x-cache"], "HIT", "providers should still be HIT");

      // posts cache should be MISS
      const postsResAfter = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      assert.equal(
        postsResAfter.headers["x-cache"],
        "MISS",
        "posts should be MISS after invalidation"
      );
    });
  });

  describe("Cache TTL", () => {
    it("should expire cache after TTL", async () => {
      // Create a standalone cache manager with very short TTL for testing
      const shortTtlCache = new RedisCacheManager({
        redisUrl: process.env.REDIS_URL || "redis://localhost:6379",
        keyPrefix: "test-ttl:",
        defaultTtl: 1, // 1 second
        enableMetrics: false,
      });

      const testKey = "test-expiry";
      await shortTtlCache.set(testKey, { data: "test" }, { ttl: 1 });

      // Immediately retrieve - should exist
      const result1 = await shortTtlCache.get(testKey);
      assert.equal(result1.ok, true, "Should retrieve successfully");
      assert.deepEqual(result1.value, { data: "test" }, "Should return correct data");

      // Redis expires the entry on its own clock, which no fake timer reaches, so the case
      // reads until the entry is gone instead of sleeping past the TTL.
      await until(
        async () => {
          const result = await shortTtlCache.get(testKey);
          assert.equal(result.ok, true, "Get operation should succeed");
          return result.value === null;
        },
        { description: "the entry to expire after its 1 s TTL", intervalMs: 50 }
      );

      await shortTtlCache.close();
    });
  });

  describe("Cache Performance", () => {
    it("should return cache HIT on repeated requests to the same endpoint", async () => {
      // First request - uncached (MISS)
      const response1 = await app.inject({
        method: "GET",
        url: "/providers",
      });
      assert.equal(response1.headers["x-cache"], "MISS", "First request should be cache MISS");

      await waitForCacheWrite();

      // Second request - cached (HIT)
      const response2 = await app.inject({
        method: "GET",
        url: "/providers",
      });
      assert.equal(response2.headers["x-cache"], "HIT", "Second request should be cache HIT");
    });
  });

  describe("Cache Statistics", () => {
    it("should track cache hits and misses", async () => {
      // Make several requests
      await app.inject({ method: "GET", url: "/providers" }); // Miss
      await app.inject({ method: "GET", url: "/providers" }); // Hit
      await app.inject({ method: "GET", url: "/providers" }); // Hit
      await app.inject({ method: "GET", url: "/templates" }); // Miss

      const stats = await cacheManager.getStats();

      assert.equal(stats.ok, true, "Stats should be retrieved successfully");
      if (stats.ok) {
        assert.ok(stats.value.hits > 0, "Should have cache hits");
        assert.ok(stats.value.misses > 0, "Should have cache misses");
        assert.ok(stats.value.hitRate > 0, "Should have hit rate");
      }
    });

    it("should track hot keys", async () => {
      // Make multiple requests to same endpoint
      for (let i = 0; i < 15; i++) {
        await app.inject({ method: "GET", url: "/providers" });
      }

      const stats = await cacheManager.getStats();

      assert.equal(stats.ok, true, "Stats should be retrieved successfully");
      if (stats.ok) {
        assert.ok(stats.value.hotKeys.length > 0, "Should have hot keys");
      }
    });
  });

  describe("Cache Error Handling", () => {
    it("should handle cache failures gracefully", async () => {
      // Close cache manager to simulate failure
      await cacheManager.close();

      // Request should still work without cache
      const response = await app.inject({
        method: "GET",
        url: "/providers",
      });

      // Graceful degradation: the route still returns 200 even though the cache
      // backend is closed. The autoCache middleware degrades to "always miss"
      // (it never serves a HIT from a dead cache and never fails the request),
      // so x-cache is MISS — never HIT — when caching is unavailable.
      assert.equal(response.statusCode, 200, "Should still return 200 status");
      assert.notEqual(
        response.headers["x-cache"],
        "HIT",
        "Should never serve a cache HIT when the backend is unavailable"
      );
    });
  });

  describe("Cache Headers", () => {
    it("should not include cache headers for non-cacheable requests", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/posts",
        payload: { content: "test" },
      });

      assert.equal(
        response.headers["x-cache"],
        undefined,
        "Should not have x-cache header for POST"
      );
    });
  });

  describe("Batch Invalidation", () => {
    it("should invalidate multiple tags at once", async () => {
      // Cache multiple endpoints with different tags, waiting for fire-and-forget to complete
      await app.inject({ method: "GET", url: "/posts", headers: { authorization: AUTH_HEADER } });
      await waitForCacheWrite();
      await app.inject({
        method: "GET",
        url: "/posts?status=DRAFT",
        headers: { authorization: AUTH_HEADER },
      });
      await waitForCacheWrite();
      await app.inject({ method: "GET", url: "/providers" });
      await waitForCacheWrite();

      // All should be cache hits now
      const response1 = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      const response2 = await app.inject({ method: "GET", url: "/providers" });

      assert.equal(response1.headers["x-cache"], "HIT", "Should be cache HIT");
      assert.equal(response2.headers["x-cache"], "HIT", "Should be cache HIT");

      // Invalidate both posts and providers caches
      await cacheManager.invalidateByTag("posts");
      await cacheManager.invalidateByTag("providers");

      // Both should be cache misses now
      const response3 = await app.inject({
        method: "GET",
        url: "/posts",
        headers: { authorization: AUTH_HEADER },
      });
      const response4 = await app.inject({ method: "GET", url: "/providers" });

      assert.equal(response3.headers["x-cache"], "MISS", "Should be cache MISS after invalidation");
      assert.equal(response4.headers["x-cache"], "MISS", "Should be cache MISS after invalidation");
    });
  });
});

describe("Cache Configuration Completeness", () => {
  it("should have cache config for all critical endpoints", () => {
    const criticalEndpoints = [
      "GET:/providers",
      "GET:/templates",
      "GET:/analytics/dashboard",
      "GET:/users/me",
      "GET:/posts",
      "GET:/projects",
    ];

    for (const endpoint of criticalEndpoints) {
      const colonIdx = endpoint.indexOf(":");
      const method = endpoint.substring(0, colonIdx);
      const route = endpoint.substring(colonIdx + 1);
      const config = getCacheConfig(method as "GET", route);
      assert.ok(config, `Config should exist for ${endpoint}`);
      assert.equal(config?.enabled, true, `Cache should be enabled for ${endpoint}`);
    }
  });

  it("should have invalidation rules for all mutation endpoints", () => {
    // Project and account keys use the registered route spellings
    // (`/accounts/:accountId/projects`, `/projects/:projectId`) — the flat
    // `/projects/:id` forms this list used to assert matched no live route,
    // so the rules they named never fired. There is no PUT project route, so
    // no key claims one; the hard-delete path carries its own rule.
    const mutationEndpoints = [
      "POST:/posts",
      "PUT:/posts/:id",
      "DELETE:/posts/:id",
      "POST:/templates",
      "PUT:/templates/:id",
      "DELETE:/templates/:id",
      "POST:/accounts/:accountId/projects",
      "DELETE:/projects/:projectId",
      "DELETE:/projects/:projectId/hard",
      "DELETE:/accounts/:accountId",
    ];

    for (const endpoint of mutationEndpoints) {
      const colonIdx = endpoint.indexOf(":");
      const method = endpoint.substring(0, colonIdx);
      const route = endpoint.substring(colonIdx + 1);
      const tags = getInvalidationTags(method, route);
      assert.ok(tags.length > 0, `Should have invalidation tags for ${endpoint}`);
    }
  });
});
