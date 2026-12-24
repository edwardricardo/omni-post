/**
 * @file redisSessionHelpers.ts
 * @description Redis-backed session management utilities: token blacklist reads,
 *              session fingerprint storage and active session tracking.
 * @layer infrastructure
 */

import { createHash } from "crypto";
import type { Redis } from "ioredis";

// Redis key prefixes
const TOKEN_BLACKLIST_PREFIX = "auth:blacklist:";
const SESSION_FINGERPRINT_PREFIX = "auth:fingerprint:";
const ACTIVE_SESSIONS_PREFIX = "auth:sessions:";

// Module-level Redis instance (set by index.ts at startup)
let redisInstance: Redis | undefined;

/**
 * @description Sets the Redis instance used by all session helper functions. Called once during
 *   application startup from index.ts.
 * @param redis - The connection every helper of this module uses
 */
export function setRedisInstance(redis: Redis): void {
  redisInstance = redis;
}

/**
 * @description Gets the current Redis instance, which AuthService reads to know whether the
 *   Redis-backed session features are available.
 * @returns The instance, or `undefined` when none has been set
 */
export function getRedisInstance(): Redis | undefined {
  return redisInstance;
}

/**
 * @description Checks whether a token has been blacklisted.
 * @param token - The token, looked up by its SHA-256 hash
 * @returns `true` when the token is blacklisted; `false` otherwise or without Redis
 */
export async function isTokenBlacklisted(token: string): Promise<boolean> {
  if (!redisInstance) return false;
  const tokenHash = createHash("sha256").update(token).digest("hex");
  const result = await redisInstance.get(`${TOKEN_BLACKLIST_PREFIX}${tokenHash}`);
  return result === "1";
}

/**
 * @description Stores a session fingerprint hash in Redis with the given TTL.
 * @param sessionId - The session the fingerprint belongs to
 * @param fingerprintHash - The hash of the device fingerprint
 * @param ttlSeconds - How long the entry is kept, in seconds
 */
export async function storeSessionFingerprint(
  sessionId: string,
  fingerprintHash: string,
  ttlSeconds: number
): Promise<void> {
  if (!redisInstance) return;
  await redisInstance.setex(
    `${SESSION_FINGERPRINT_PREFIX}${sessionId}`,
    ttlSeconds,
    fingerprintHash
  );
}

/**
 * @description Tracks an active session for a user (Redis set with TTL).
 * @param userId - The user the session belongs to
 * @param sessionId - The session added to the user's set
 * @param ttlSeconds - How long the user's set is kept, in seconds
 */
export async function trackActiveSession(
  userId: string,
  sessionId: string,
  ttlSeconds: number
): Promise<void> {
  if (!redisInstance) return;
  await redisInstance.sadd(`${ACTIVE_SESSIONS_PREFIX}${userId}`, sessionId);
  await redisInstance.expire(`${ACTIVE_SESSIONS_PREFIX}${userId}`, ttlSeconds);
}

/**
 * @description Gets the number of active sessions for a user.
 * @param userId - The user whose sessions are counted
 * @returns The count; `0` without Redis
 */
export async function getActiveSessionCount(userId: string): Promise<number> {
  if (!redisInstance) return 0;
  return redisInstance.scard(`${ACTIVE_SESSIONS_PREFIX}${userId}`);
}
