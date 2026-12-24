/**
 * @file database.ts
 * @description Health checker for the database's connectivity, asked through the repository
 *              port's ping so the latency measures the connection and never the size of a table.
 * @layer infrastructure
 */
import type { HealthChecker, HealthCheckResult } from "../types.js";
import { DEGRADED_LATENCY_MS } from "../thresholds.js";
import type { RepoPort } from "@ports/core";

export class DatabaseHealthChecker implements HealthChecker {
  /**
   * @param database - The repository whose ping the check asks; it reads no table.
   */
  constructor(private readonly database: Pick<RepoPort, "ping">) {}

  /**
   * @method check
   * @description Pings the database once and grades the answer by its latency: healthy up to one
   *   second, degraded above it, and unhealthy when the ping fails. A ping slower than the
   *   manager's timeout never reaches this grading: the manager reports it unhealthy first.
   * @returns The status, the latency in milliseconds, a message and the report's details.
   */
  async check(): Promise<HealthCheckResult> {
    const startTime = Date.now();

    try {
      const ping = await this.database.ping();
      const latency = Date.now() - startTime;

      if (!ping.ok) {
        return {
          status: "unhealthy",
          latency,
          message: "Database connection failed",
          error: "Database connectivity test failed",
          details: { errorType: ping.error },
        };
      }

      let status: HealthCheckResult["status"] = "healthy";
      let message = "Database is healthy";

      if (latency > DEGRADED_LATENCY_MS) {
        status = "degraded";
        message = `Database response time elevated: ${latency}ms`;
      }

      return {
        status,
        latency,
        message,
        details: {
          responseTime: latency,
          engine: "postgresql",
        },
      };
    } catch (error: unknown) {
      const latency = Date.now() - startTime;
      return {
        status: "unhealthy",
        latency,
        message: "Database connection failed",
        error: error instanceof Error ? error.message : String(error),
        details: {
          errorType: error instanceof Error ? error.constructor.name : "Unknown",
          code: error instanceof Error && "code" in error ? error.code : undefined,
        },
      };
    }
  }
}
