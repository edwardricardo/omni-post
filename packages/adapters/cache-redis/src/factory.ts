/**
 * @file factory.ts
 * @description Factory functions (createCacheManager, resetCacheManager) for creating and
 *              managing the global RedisCacheManager instance.
 * @layer infrastructure
 */

import type { CacheConfig } from "./types.js";
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";
import { RedisCacheManager } from "./cache-manager.js";

// Global cache instance
let globalCache: RedisCacheManager | null = null;

/**
 * @description Returns the process's cache manager, building it on the first call.
 * @param config - Configuration used when the manager is built; ignored afterwards.
 * @param scheduler - Scheduler of the manager's cleanup tasks; without one they do not run.
 * @returns The manager.
 */
export function createCacheManager(
  config: CacheConfig,
  scheduler?: BackgroundTaskScheduler
): RedisCacheManager {
  if (!globalCache) {
    globalCache = new RedisCacheManager(config, scheduler);
  }
  return globalCache;
}

/**
 * @description Forgets the process's cache manager, so the next `createCacheManager` builds a
 *   new one. It does not close the old one: the caller closes it first.
 */
export function resetCacheManager(): void {
  globalCache = null;
}
