/**
 * @file invalidation.ts
 * @description Cache invalidation manager: removes keys by tag, by pattern and by the
 *              dependency graph it tracks.
 * @layer infrastructure
 */

import pino from "pino";
import type { Redis } from "ioredis";
import type { Result } from "@shared/types";
import { ok, err } from "@shared/types";
import type { L1CacheManager } from "./l1-cache.js";

const logger = pino({
  name: "redis-cache:invalidation",
  level: process.env.LOG_LEVEL || "info",
});

export class CacheInvalidationManager {
  private dependencyGraph = new Map<string, Set<string>>();

  constructor(
    private redis: Redis,
    private l1Cache: L1CacheManager,
    private keyPrefix: string
  ) {}

  /**
   * @method updateDependencyGraph
   * @description Records `key` as depending on each of `dependencies`, so invalidating one of
   *   them removes `key`.
   * @param key - The cache key that depends on the others.
   * @param dependencies - The keys `key` depends on.
   */
  updateDependencyGraph(key: string, dependencies: string[]): void {
    for (const dependency of dependencies) {
      if (!this.dependencyGraph.has(dependency)) {
        this.dependencyGraph.set(dependency, new Set());
      }
      this.dependencyGraph.get(dependency)!.add(key);
    }
  }

  /**
   * @method removeDependency
   * @description Removes `key` from the dependents of every dependency in the graph.
   * @param key - The cache key to forget.
   */
  removeDependency(key: string): void {
    this.dependencyGraph.forEach((deps) => {
      deps.delete(key);
    });
  }

  /**
   * @method clearDependencies
   * @description Empties the dependency graph.
   */
  clearDependencies(): void {
    this.dependencyGraph.clear();
  }

  /**
   * @method invalidateByTag
   * @description Removes every key carrying `tag` from L1 and from Redis, with the tag set itself.
   * @param tag - The tag whose keys are removed.
   * @returns ok(count) with the number of keys removed, or err("CACHE_ERROR").
   */
  async invalidateByTag(tag: string): Promise<Result<number, "CACHE_ERROR">> {
    try {
      // 1) Clear L1 via in-memory tag index (synchronous, always consistent).
      //    L1 is populated first in set(), so its tag index is always up to
      //    date even when Redis tag writes are still in flight.
      //    Returns the deleted keys so we can also clear them from Redis.
      const l1DeletedKeys = this.l1Cache.deleteByTag(tag);

      // 2) Also get keys from Redis tag index (may have additional entries
      //    from other processes or entries evicted from L1).
      const redisTagKeys = await this.redis.smembers(`tag:${tag}`);

      // 3) Combine L1 keys + Redis tag keys for comprehensive L2 cleanup.
      //    L1 keys cover the case where Redis tag writes haven't completed.
      //    Redis tag keys cover cross-process and evicted entries.
      const allKeys = new Set([...l1DeletedKeys, ...redisTagKeys]);
      let redisDeleted = 0;

      if (allKeys.size > 0) {
        redisDeleted = await this.redis.del(...allKeys);
      }
      // Always clean the tag set itself
      await this.redis.del(`tag:${tag}`);

      const totalDeleted = l1DeletedKeys.length + redisDeleted;
      logger.info(`Invalidated tag: ${tag} (L1: ${l1DeletedKeys.length}, L2: ${redisDeleted})`);
      return ok(totalDeleted);
    } catch (error: unknown) {
      logger.error(`Cache invalidation error for tag ${tag}: ${error}`);
      return err("CACHE_ERROR");
    }
  }

  /**
   * @method invalidateByPattern
   * @description Removes every Redis key that matches `pattern`, and the same keys from L1.
   * @param pattern - A Redis glob pattern over the prefixed keys.
   * @returns ok(count) with the number of keys removed, or err("CACHE_ERROR").
   */
  async invalidateByPattern(pattern: string): Promise<Result<number, "CACHE_ERROR">> {
    try {
      const keys = await this.redis.keys(pattern);
      let deletedCount = 0;

      if (keys.length > 0) {
        // Remove from L1 cache
        for (const key of keys) {
          const cleanKey = key.replace(this.keyPrefix, "");
          this.l1Cache.delete(cleanKey);
        }

        deletedCount = await this.redis.del(...keys);
      }

      logger.info(`Invalidated ${deletedCount} keys with pattern: ${pattern}`);
      return ok(deletedCount);
    } catch (error: unknown) {
      logger.error(`Cache pattern invalidation error for pattern ${pattern}: ${error}`);
      return err("CACHE_ERROR");
    }
  }

  /**
   * @method invalidateByDependencies
   * @description Removes, through `delFn`, every key recorded as depending on one of
   *   `dependencies`.
   * @param dependencies - The keys whose dependents are removed.
   * @param delFn - Removes one key from every tier.
   * @returns ok(count) with the number of dependent keys, or err("CACHE_ERROR").
   */
  async invalidateByDependencies(
    dependencies: string[],
    delFn: (key: string) => Promise<Result<boolean, "CACHE_ERROR">>
  ): Promise<Result<number, "CACHE_ERROR">> {
    try {
      const keysToInvalidate = new Set<string>();

      for (const dependency of dependencies) {
        const dependentKeys = this.dependencyGraph.get(dependency);
        if (dependentKeys) {
          dependentKeys.forEach((key) => keysToInvalidate.add(key));
        }
      }

      if (keysToInvalidate.size === 0) {
        return ok(0);
      }

      // Invalidate all dependent keys
      const promises = Array.from(keysToInvalidate).map((key) => delFn(key));
      await Promise.all(promises);

      logger.info(
        `Invalidated ${keysToInvalidate.size} keys by dependencies: ${dependencies.join(", ")}`
      );
      return ok(keysToInvalidate.size);
    } catch (error: unknown) {
      logger.error(`Cache dependency invalidation error: ${error}`);
      return err("CACHE_ERROR");
    }
  }
}
