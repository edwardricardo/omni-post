/**
 * @file redis.ts
 * @description Health checkers for Redis: `RedisHealthChecker` pings the server, writes, reads
 *              and deletes a short-lived test key, and grades memory use and latency;
 *              `CacheHealthChecker` reports the cache manager's health and statistics.
 * @layer infrastructure
 */
import { randomUUID } from "node:crypto";
import type { HealthChecker, HealthCheckResult } from "../types.js";
import type { RedisCacheManager } from "@adapters/cache-redis";

/** The commands of a Redis client that `RedisHealthChecker.check` sends, and nothing else. */
interface RedisHealthClient {
  ping(): Promise<string>;
  set(key: string, value: string, expiryMode: "EX", seconds: number): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
  info(): Promise<string>;
}

export class RedisHealthChecker implements HealthChecker {
  constructor(private readonly redis: RedisHealthClient) {}

  /**
   * @method check
   * @description Pings Redis, writes a test key no other check shares, under the `health_check:`
   *              prefix with a 10 s expiry, reads it back and deletes it, then reads INFO and
   *              grades the server's memory use and the check's latency.
   * @returns `healthy` with the latency, memory, client count and version in its details;
   *          `degraded` when memory use is above 90 % of `maxmemory` or the latency is above one
   *          second; `unhealthy` with the error's message and type when a command fails, the ping
   *          does not answer PONG or the key reads back another value.
   */
  async check(): Promise<HealthCheckResult> {
    const startTime = Date.now();

    try {
      // Test basic connectivity
      const pong = await this.redis.ping();
      if (pong !== "PONG") {
        throw new Error("Redis ping failed");
      }

      // Test read/write operations. Checks run concurrently, in one process and in every pod
      // against one Redis, so each writes a key of its own: on a shared key one check's DEL can
      // land before another's GET.
      const testKey = `health_check:${randomUUID()}`;
      const testValue = "health_check_value";

      await this.redis.set(testKey, testValue, "EX", 10);
      const retrievedValue = await this.redis.get(testKey);
      await this.redis.del(testKey);

      if (retrievedValue !== testValue) {
        throw new Error("Redis read/write test failed");
      }

      const latency = Date.now() - startTime;

      // Get Redis info
      const info = await this.redis.info();
      const memoryInfo = this.parseRedisInfo(info, "memory");
      const clientsInfo = this.parseRedisInfo(info, "clients");

      let status: HealthCheckResult["status"] = "healthy";
      let message = "Redis is healthy";

      // Check memory usage
      const usedMemory = parseInt(memoryInfo["used_memory"] || "0");
      const maxMemory = parseInt(memoryInfo["maxmemory"] || "0");

      if (maxMemory > 0 && usedMemory / maxMemory > 0.9) {
        status = "degraded";
        message = "Redis memory usage is high";
      }

      // Check response time
      if (latency > 1000) {
        status = "degraded";
        message = "Redis response time elevated";
      }

      return {
        status,
        latency,
        message,
        details: {
          responseTime: latency,
          usedMemory: usedMemory,
          maxMemory: maxMemory,
          memoryUsagePercent: maxMemory > 0 ? Math.round((usedMemory / maxMemory) * 100) : 0,
          connectedClients: parseInt(clientsInfo["connected_clients"] || "0"),
          version: this.parseRedisInfo(info, "server")["redis_version"] || "unknown",
        },
      };
    } catch (error: unknown) {
      const latency = Date.now() - startTime;
      return {
        status: "unhealthy",
        latency,
        message: "Redis connection failed",
        error: error instanceof Error ? error.message : String(error),
        details: {
          errorType: error instanceof Error ? error.constructor.name : "Unknown",
        },
      };
    }
  }

  private parseRedisInfo(info: string, section: string): Record<string, string> {
    const result: Record<string, string> = {};
    const lines = info.split("\r\n");
    let inSection = false;

    for (const line of lines) {
      if (line.startsWith(`# ${section.charAt(0).toUpperCase() + section.slice(1)}`)) {
        inSection = true;
        continue;
      }
      if (line.startsWith("#")) {
        inSection = false;
        continue;
      }
      if (inSection && line.includes(":")) {
        const [key, value] = line.split(":");
        if (key && value !== undefined) {
          result[key] = value;
        }
      }
    }

    return result;
  }
}

export class CacheHealthChecker implements HealthChecker {
  constructor(private cacheManager: RedisCacheManager) {}

  /**
   * @method check
   * @description Asks the cache manager for its own health verdict and, when it gives one, for
   *              its statistics.
   * @returns The manager's status with its latency and, when the statistics answer, the hit
   *          rate, the key count and the memory use in its details; `unhealthy` when the
   *          manager's check fails or raises.
   */
  async check(): Promise<HealthCheckResult> {
    const startTime = Date.now();

    try {
      // Use the cache manager's built-in health check
      const healthResult = await this.cacheManager.healthCheck();

      if (!healthResult.ok) {
        return {
          status: "unhealthy",
          latency: Date.now() - startTime,
          message: "Cache health check failed",
          error: "Cache manager health check returned error",
        };
      }

      // Get cache statistics
      const statsResult = await this.cacheManager.getStats();
      const stats = statsResult.ok ? statsResult.value : null;

      const latency = Date.now() - startTime;

      return {
        status: healthResult.value.status,
        latency,
        message: `Cache is ${healthResult.value.status}`,
        details: {
          responseTime: latency,
          cacheLatency: healthResult.value.latency,
          stats: stats
            ? {
                hitRate: stats.hitRate,
                totalKeys: stats.totalKeys,
                memoryUsage: stats.memoryUsage,
              }
            : null,
        },
      };
    } catch (error: unknown) {
      const latency = Date.now() - startTime;
      return {
        status: "unhealthy",
        latency,
        message: "Cache health check failed",
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
}
