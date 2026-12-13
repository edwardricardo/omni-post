/**
 * @file index.ts
 * @description Barrel exports for the external-apis adapter — exposes ExternalApiCircuitBreaker
 *              and its shared factory.
 * @layer infrastructure
 */
export {
  ExternalApiCircuitBreaker,
  type ExternalApiOptions,
  type CircuitBreakerStatus,
  type CircuitBreakerLimits,
  DEFAULT_EXTERNAL_API_OPTIONS,
  ANALYTICS_CB_OPTIONS,
  METADATA_CB_OPTIONS,
  CACHE_MAX_ENTRIES,
  BREAKERS_MAX_ENTRIES,
  hashCallScope,
  isPresentDiscriminant,
} from "./circuitBreaker.js";

// Global circuit breaker instance
import client from "prom-client";
import { ExternalApiCircuitBreaker } from "./circuitBreaker.js";

let globalCircuitBreaker: ExternalApiCircuitBreaker | null = null;

/**
 * @function createExternalApiCircuitBreaker
 * @description Returns the process's one external-API circuit breaker, built by the first call
 *              with that call's registry and Redis URL; a later call gets the same instance and
 *              its arguments are not read.
 * @param registry - The registry the breaker's metrics are registered on, on the first call
 * @param redisUrl - The Redis of the breaker's fallback response cache, on the first call
 * @returns The process's breaker
 */
export function createExternalApiCircuitBreaker(
  registry: client.Registry,
  redisUrl?: string
): ExternalApiCircuitBreaker {
  if (!globalCircuitBreaker) {
    globalCircuitBreaker = new ExternalApiCircuitBreaker(registry, redisUrl);
  }
  return globalCircuitBreaker;
}
