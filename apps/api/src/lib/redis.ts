/**
 * @file redis.ts
 * @description Provides centralized Redis connection factory supporting both REDIS_URL
 *              (PaaS) and REDIS_HOST/PORT (Docker Compose) configuration styles.
 * @layer infrastructure
 */

import { Redis } from "ioredis";
import { env } from "../config/env.js";

/**
 * @description The address of Redis: `REDIS_URL` when it is set, else one built from `REDIS_HOST`,
 *   `REDIS_PORT` and `REDIS_PASSWORD`.
 * @returns A `redis://` or `rediss://` address, its password included
 */
export function getRedisUrl(): string {
  // Priority 1: REDIS_URL (Railway, Heroku, etc.)
  if (env.REDIS_URL) {
    return env.REDIS_URL;
  }

  // Priority 2: Individual components (Docker Compose)
  const host = env.REDIS_HOST || "localhost";
  const port = env.REDIS_PORT || "6379";
  const password = env.REDIS_PASSWORD;

  // Build Redis URL
  if (password) {
    return `redis://:${password}@${host}:${port}`;
  }

  return `redis://${host}:${port}`;
}

/**
 * @description Creates a Redis connection with the standard options, on the address of the environment.
 *
 * `maxRetriesPerRequest: null` is the canonical signal for a BullMQ Worker
 * connection. When detected, this factory omits `commandTimeout` because
 * BullMQ blocking commands (BZPOPMIN, XREAD BLOCK) legitimately wait
 * indefinitely — any commandTimeout surfaces as spurious "Command timed
 * out" errors even on healthy Redis (BullMQ issue #2619). Worker liveness
 * is enforced via lockDuration + stalledInterval (BullMQ-side) and TCP
 * keepAlive (transport-side).
 *
 * For default (cache / producer) callers, a 5 s commandTimeout fails fast
 * on a hung Redis without stalling request handlers.
 *
 * @param options - The database index, 0 by default, and the retries of each command, 3 by default;
 *   `null` retries mark the connection of a worker
 * @returns The connection, which opens on its first command
 */
export function createRedisConnection(
  options: {
    db?: number;
    maxRetriesPerRequest?: number | null;
  } = {}
): Redis {
  const redisUrl = getRedisUrl();
  const isBullMQWorker = options.maxRetriesPerRequest === null;

  return new Redis(redisUrl, {
    maxRetriesPerRequest: isBullMQWorker ? null : (options.maxRetriesPerRequest ?? 3),
    db: options.db ?? 0,
    lazyConnect: true,
    enableOfflineQueue: true,
    connectTimeout: 10_000,
    ...(isBullMQWorker ? { keepAlive: 30_000 } : { commandTimeout: 5_000 }),
  });
}

/**
 * @description Duplicates a Redis connection for subscribe-mode (pub/sub) use.
 *
 * A subscribe-mode connection blocks indefinitely waiting for messages, so it
 * must carry NO command timeout at all. `parent.duplicate({ commandTimeout: 0 })`
 * is the WRONG way to express that: `0` is not a "disabled" sentinel — ioredis
 * guards on `typeof options.commandTimeout === "number"`, so a `0` (a number)
 * arms a real 0 ms timer that fires the instant SUBSCRIBE/PSUBSCRIBE is issued
 * and surfaces as a spurious "Command timed out" error. ioredis >=5.11 makes
 * this a hard failure (previously it was tolerated background noise against a
 * remote Redis — homelab finding F-1). An assigned `undefined` is equally wrong
 * under `exactOptionalPropertyTypes`.
 *
 * The ONLY correct disable is to OMIT the key entirely. We therefore destructure
 * `commandTimeout` OUT of the parent's resolved options and rebuild the
 * connection from the remainder — mirroring `Redis.duplicate()` (which does
 * `new Redis({ ...this.options })`) so host/port/db/auth/tls/lazyConnect all
 * carry over unchanged, minus the timeout.
 *
 * @param parent - The source connection whose resolved options are cloned.
 * @returns A new, distinct Redis connection with no `commandTimeout` set.
 */
export function duplicateForSubscriber(parent: Redis): Redis {
  const { commandTimeout: _commandTimeout, replyMapping, ...rest } = parent.options;
  return new Redis({ ...rest, ...(replyMapping !== undefined && { replyMapping }) });
}
