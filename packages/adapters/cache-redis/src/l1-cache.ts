/**
 * @file l1-cache.ts
 * @description In-memory L1 cache manager with LRU eviction, memory-size tracking and a tag
 *              index, used by the Redis cache manager in front of Redis.
 * @layer infrastructure
 */

import pino from "pino";
import type { CacheItem, InternalCacheStats } from "./types.js";

const logger = pino({
  name: "redis-cache:l1",
  level: process.env.LOG_LEVEL || "info",
});

export class L1CacheManager {
  private l1Cache = new Map<string, CacheItem>();
  private tagIndex = new Map<string, Set<string>>();
  private maxL1Items = 1000;
  private maxL1MemoryBytes = 50 * 1024 * 1024; // 50MB
  private stats: InternalCacheStats;

  constructor(stats: InternalCacheStats) {
    this.stats = stats;
  }

  /**
   * @method get
   * @description Reads an entry, expired or not; the caller checks `isValid`.
   * @param key - The cache key.
   * @returns The entry, or undefined when L1 does not hold the key.
   */
  get(key: string): CacheItem | undefined {
    return this.l1Cache.get(key);
  }

  /**
   * @method set
   * @description Stores an entry and indexes it under its tags, evicting the least recently used
   *   entry first when the item count or the memory budget would be exceeded.
   * @param key - The cache key.
   * @param item - The entry with its metadata.
   */
  set(key: string, item: CacheItem): void {
    // Check memory limits before adding
    if (this.l1Cache.size >= this.maxL1Items) {
      this.evictLRU();
    }

    const estimatedSize = JSON.stringify(item).length * 2; // UTF-16
    if (this.calculateMemoryUsage() + estimatedSize > this.maxL1MemoryBytes) {
      this.evictLRU();
    }

    this.l1Cache.set(key, item);

    // Track tag-to-key mappings in memory for fast invalidation
    if (item.metadata.tags) {
      for (const tag of item.metadata.tags) {
        if (!this.tagIndex.has(tag)) {
          this.tagIndex.set(tag, new Set());
        }
        this.tagIndex.get(tag)!.add(key);
      }
    }
  }

  /**
   * @method delete
   * @description Removes an entry and its key from the tag index.
   * @param key - The cache key.
   */
  delete(key: string): void {
    // Remove from tag index before deleting
    const item = this.l1Cache.get(key);
    if (item?.metadata.tags) {
      for (const tag of item.metadata.tags) {
        this.tagIndex.get(tag)?.delete(key);
      }
    }
    this.l1Cache.delete(key);
  }

  /**
   * @method getKeysByTag
   * @description Lists the keys indexed under a tag, without deleting them.
   * @param tag - The tag.
   * @returns The keys, empty when the tag is unknown.
   */
  getKeysByTag(tag: string): string[] {
    const keys = this.tagIndex.get(tag);
    return keys ? [...keys] : [];
  }

  /**
   * @method deleteByTag
   * @description Deletes every L1 entry indexed under a tag, through the in-memory tag index with
   *   no Redis dependency, and drops the tag from the index.
   * @param tag - The tag.
   * @returns The deleted keys, so the caller can also clear them from L2.
   */
  deleteByTag(tag: string): string[] {
    const keys = this.tagIndex.get(tag);
    if (!keys || keys.size === 0) return [];

    const deletedKeys: string[] = [];
    for (const key of keys) {
      this.l1Cache.delete(key);
      deletedKeys.push(key);
    }
    this.tagIndex.delete(tag);
    return deletedKeys;
  }

  /**
   * @method clear
   * @description Empties the cache and the tag index.
   */
  clear(): void {
    this.l1Cache.clear();
    this.tagIndex.clear();
  }

  /**
   * @method size
   * @description Counts the entries held.
   * @returns The number of entries.
   */
  size(): number {
    return this.l1Cache.size;
  }

  /**
   * @method isValid
   * @description Tells whether an entry has not expired yet.
   * @param entry - The entry.
   * @returns True while the entry's expiry lies in the future.
   */
  isValid(entry: CacheItem): boolean {
    return entry.metadata.expiresAt > Date.now();
  }

  /**
   * @method calculateMemoryUsage
   * @description Estimates the memory the entries take, two bytes per UTF-16 code unit of each key
   *   and of each serialized entry.
   * @returns The estimate, in bytes.
   */
  calculateMemoryUsage(): number {
    let total = 0;
    for (const [key, entry] of this.l1Cache.entries()) {
      total += key.length * 2 + JSON.stringify(entry).length * 2;
    }
    return total;
  }

  private evictLRU(): void {
    let oldestKey = "";
    let oldestTime = Date.now();

    for (const [key, entry] of this.l1Cache.entries()) {
      const lastAccess = entry.metadata.hitCount === 0 ? entry.metadata.createdAt : Date.now();
      if (lastAccess < oldestTime) {
        oldestTime = lastAccess;
        oldestKey = key;
      }
    }

    if (oldestKey) {
      this.l1Cache.delete(oldestKey);
      this.stats.evictions++;
      logger.debug(`Evicted LRU cache entry: ${oldestKey}`);
    }
  }

  /**
   * @method cleanupExpired
   * @description Deletes every expired entry.
   */
  cleanupExpired(): void {
    const now = Date.now();
    let cleanedCount = 0;

    for (const [key, entry] of this.l1Cache.entries()) {
      if (entry.metadata.expiresAt < now) {
        this.l1Cache.delete(key);
        cleanedCount++;
      }
    }

    if (cleanedCount > 0) {
      logger.debug(`Cleaned up ${cleanedCount} expired L1 cache entries`);
    }
  }
}
