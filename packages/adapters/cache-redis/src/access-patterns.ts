/**
 * @file access-patterns.ts
 * @description Tracks cache access frequency and response times per key for intelligent
 *              warming and eviction prioritization.
 * @layer infrastructure
 */

import type { AccessPattern } from "./types.js";

export class AccessPatternTracker {
  private accessPatterns = new Map<string, AccessPattern>();
  private responseTimes: number[] = [];

  /**
   * @method updatePattern
   * @description Counts one access to a key. Past 10,000 tracked keys, the 1,000 least recently
   *   accessed are dropped.
   * @param key - The cache key.
   * @param startTime - When the access started, in epoch milliseconds.
   */
  updatePattern(key: string, startTime: number): void {
    const pattern = this.accessPatterns.get(key) || {
      key,
      frequency: 0,
      lastAccess: startTime,
      avgResponseTime: 0,
    };

    pattern.frequency++;
    pattern.lastAccess = startTime;
    this.accessPatterns.set(key, pattern);

    // Cleanup old patterns periodically (keep last 10,000)
    if (this.accessPatterns.size > 10000) {
      const oldPatterns = Array.from(this.accessPatterns.entries())
        .sort(([_, a], [__, b]) => a.lastAccess - b.lastAccess)
        .slice(0, 1000);

      for (const [key] of oldPatterns) {
        this.accessPatterns.delete(key);
      }
    }
  }

  /**
   * @method recordResponseTime
   * @description Records how long an operation took until now, keeping the last 1,000 samples.
   * @param startTime - When the operation started, in epoch milliseconds.
   */
  recordResponseTime(startTime: number): void {
    const responseTime = Date.now() - startTime;
    this.responseTimes.push(responseTime);

    // Keep only last 1000 response times
    if (this.responseTimes.length > 1000) {
      this.responseTimes.shift();
    }
  }

  /**
   * @method getAllPatterns
   * @description Gives the tracked patterns: the live map, not a copy.
   * @returns The access pattern of each tracked key.
   */
  getAllPatterns(): Map<string, AccessPattern> {
    return this.accessPatterns;
  }

  /**
   * @method getHotKeys
   * @description Lists the most accessed keys, the most frequent first.
   * @param limit - The most keys to return.
   * @returns Each key with its access count, under both `hits` and `frequency`.
   */
  getHotKeys(limit = 10): Array<{ key: string; hits: number; frequency: number }> {
    return Array.from(this.accessPatterns.entries())
      .sort(([_, a], [__, b]) => b.frequency - a.frequency)
      .slice(0, limit)
      .map(([key, pattern]) => ({
        key,
        hits: pattern.frequency,
        frequency: pattern.frequency,
      }));
  }

  /**
   * @method getAverageResponseTime
   * @description Averages the recorded response times.
   * @returns The mean in milliseconds, or 0 with no sample.
   */
  getAverageResponseTime(): number {
    if (this.responseTimes.length === 0) {
      return 0;
    }
    return this.responseTimes.reduce((sum, t) => sum + t, 0) / this.responseTimes.length;
  }

  /**
   * @method clear
   * @description Forgets every pattern and every response time.
   */
  clear(): void {
    this.accessPatterns.clear();
    this.responseTimes = [];
  }

  /**
   * @method cleanupOldPatterns
   * @description Drops the patterns whose last access is before a cutoff.
   * @param cutoffTime - The cutoff, in epoch milliseconds.
   */
  cleanupOldPatterns(cutoffTime: number): void {
    for (const [key, pattern] of this.accessPatterns.entries()) {
      if (pattern.lastAccess < cutoffTime) {
        this.accessPatterns.delete(key);
      }
    }
  }
}
