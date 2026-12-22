/**
 * @file logger.ts
 * @description Provides the unified Pino logger factory with automatic redaction of
 *              sensitive fields and structured JSON output for all API components.
 * @layer infrastructure
 */

import pino, { Logger, LoggerOptions } from "pino";
import { REDACT_CENSOR, REDACT_PATHS } from "@observability/logger";
import { env } from "../config/env.js";

/**
 * Base logger options
 */
const baseOptions: LoggerOptions = {
  level: env.LOG_LEVEL || "info",
  // The one list every logger applies lives in `@observability/logger` (ADR-0034, decision 8).
  redact: {
    paths: [...REDACT_PATHS],
    censor: REDACT_CENSOR,
  },
  formatters: {
    level: (label) => ({ level: label }),
    // Pino hands the logger's `name` to this formatter with the other root bindings,
    // so a formatter that omits it strips the name from every line `createLogger(name)` writes.
    bindings: (bindings) => ({
      pid: bindings.pid,
      host: bindings.hostname,
      ...(bindings.name !== undefined && { name: bindings.name }),
      service: "omnipost-api",
    }),
  },
  timestamp: pino.stdTimeFunctions.isoTime,
};

/**
 * Create logger options with test environment handling
 */
function createLoggerOptions(name: string): LoggerOptions {
  return {
    ...baseOptions,
    name,
  };
}

/**
 * Create a destination for the logger
 * Uses synchronous destination in test environment to prevent hanging tests
 */
function createDestination() {
  if (env.NODE_ENV === "test") {
    return pino.destination({ sync: true });
  }
  return undefined; // Use default (stdout)
}

/**
 * @description Creates a named Pino logger with the shared options (redaction, level,
 *              bindings) and a synchronous destination under the test environment.
 * @param name - Logger name (e.g., "http", "database", "queue")
 * @returns The configured logger
 */
export function createLogger(name: string): Logger {
  const options = createLoggerOptions(name);
  const destination = createDestination();

  if (destination) {
    return pino(options, destination);
  }

  return pino(options);
}

// Pre-configured loggers for common use cases
export const logger = createLogger("api");
export const authLogger = createLogger("auth");
export const providerLogger = createLogger("provider");

/**
 * @description Creates a child logger that attaches the given bindings to every entry.
 * @param parent - Parent logger instance
 * @param bindings - Additional context to attach to all log entries
 * @returns The child logger
 */
export function createChildLogger(parent: Logger, bindings: Record<string, unknown>): Logger {
  return parent.child(bindings);
}

// Re-export pino types for convenience
export type { Logger, LoggerOptions } from "pino";
