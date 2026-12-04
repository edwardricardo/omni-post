/**
 * @file resilience.ts
 * @description Queue resilience primitives used by the BullMQ adapter: the circuit breaker
 *              and the exponential backoff retry wrapper.
 * @layer infrastructure
 */
import CircuitBreaker from "opossum";
import { createLogger } from "@observability/logger";

const logger = createLogger("adapter:queue-bullmq:resilience");

export interface CircuitBreakerOptions {
  timeout: number;
  errorThresholdPercentage: number;
  resetTimeout: number;
  monitoringPeriod: number;
  halfOpenRetries: number;
}

export const DEFAULT_CIRCUIT_BREAKER_OPTIONS: CircuitBreakerOptions = {
  timeout: 5000,
  errorThresholdPercentage: 50,
  resetTimeout: 30000,
  monitoringPeriod: 10000,
  halfOpenRetries: 3,
};

export interface RetryOptions {
  maxRetries: number;
  baseDelay: number;
  maxDelay: number;
  backoffMultiplier: number;
}

export const DEFAULT_RETRY_OPTIONS: RetryOptions = {
  maxRetries: 3,
  baseDelay: 100,
  maxDelay: 5000,
  backoffMultiplier: 2,
};

/**
 * @description Wraps a queue operation in an opossum circuit breaker whose options are the
 *              defaults overridden by `options`; `monitoringPeriod` sets the rolling statistics
 *              window and `halfOpenRetries` the number of buckets it is split into. The open,
 *              half-open and close transitions are logged.
 * @param fn - The operation the breaker guards.
 * @param options - Overrides of `DEFAULT_CIRCUIT_BREAKER_OPTIONS`.
 * @returns The breaker; `fire(...args)` runs `fn` through it.
 */
export function createCircuitBreaker<T extends unknown[], R>(
  fn: (...args: T) => Promise<R>,
  options: Partial<CircuitBreakerOptions> = {}
): CircuitBreaker<T, R> {
  const opts = { ...DEFAULT_CIRCUIT_BREAKER_OPTIONS, ...options };

  const breaker = new CircuitBreaker<T, R>(fn, {
    timeout: opts.timeout,
    errorThresholdPercentage: opts.errorThresholdPercentage,
    resetTimeout: opts.resetTimeout,
    rollingCountTimeout: opts.monitoringPeriod,
    rollingCountBuckets: opts.halfOpenRetries,
  });

  breaker.on("open", () => {
    logger.warn("Circuit breaker opened - blocking requests");
  });

  breaker.on("halfOpen", () => {
    logger.info("Circuit breaker half-open - testing requests");
  });

  breaker.on("close", () => {
    logger.info("Circuit breaker closed - normal operation");
  });

  return breaker;
}

/**
 * @description Runs `operation` and retries it up to `maxRetries` times after a failure, waiting
 *              `baseDelay * backoffMultiplier ** attempt` capped at `maxDelay`, plus up to 10 %
 *              jitter, between attempts. Each retry is logged as a warning.
 * @param operation - The asynchronous operation to run.
 * @param options - Overrides of `DEFAULT_RETRY_OPTIONS`.
 * @returns The result of the first attempt that succeeds; rejects with the last error, a thrown
 *          non-`Error` value wrapped in an `Error`, once every attempt has failed.
 */
export async function withExponentialBackoff<T>(
  operation: () => Promise<T>,
  options: Partial<RetryOptions> = {}
): Promise<T> {
  const opts = { ...DEFAULT_RETRY_OPTIONS, ...options };
  let lastError: Error;

  for (let attempt = 0; attempt <= opts.maxRetries; attempt++) {
    try {
      return await operation();
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error(String(error));

      if (attempt === opts.maxRetries) {
        break;
      }

      const delay = Math.min(
        opts.baseDelay * Math.pow(opts.backoffMultiplier, attempt),
        opts.maxDelay
      );

      const jitteredDelay = delay + Math.random() * delay * 0.1;

      logger.warn(
        {
          attempt: attempt + 1,
          maxAttempts: opts.maxRetries + 1,
          retryInMs: Math.round(jitteredDelay),
          err: lastError,
        },
        "Operation failed, retrying"
      );

      await new Promise((resolve) => setTimeout(resolve, jitteredDelay));
    }
  }

  throw lastError!;
}
