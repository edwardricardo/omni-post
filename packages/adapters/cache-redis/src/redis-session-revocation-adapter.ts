/**
 * @file redis-session-revocation-adapter.ts
 * @description Redis implementation of `SessionRevocationPort` over the `RedisCacheManager` the
 *              composition root builds. Unlike `RedisCacheAdapter`, which answers "absent" when
 *              Redis fails, it passes the manager's failure on. The manager's in-process layer
 *              keeps only what it holds, so it can answer that a session is revoked and never that
 *              it is not: every "not revoked" is Redis's own answer.
 * @layer infrastructure
 */

import { COMMON_ERRORS, RegisteredError, err, ok, type Result } from "@shared/types";
import type { SessionRevocationPort } from "@ports/core";
import type { RedisCacheManager } from "./cache-manager.js";

/** Where a marker is kept: the prefix, then the session's id. */
const KEY_PREFIX = "customer-session-revoked:";

/** The tag that groups every marker. */
const TAG = "customer-revoked-session";

export class RedisSessionRevocationAdapter implements SessionRevocationPort {
  constructor(private readonly manager: Pick<RedisCacheManager, "set" | "has">) {}

  /**
   * @method revoke
   * @description Stores the marker of a session.
   * @param sessionId - The session that ends
   * @param ttlSeconds - How long the marker is kept, in whole seconds
   * @returns `ok` once Redis holds the marker; TRANSIENT_FAILURE when it did not take it. The
   *   manager logs why
   */
  async revoke(sessionId: string, ttlSeconds: number): Promise<Result<void, RegisteredError>> {
    const stored = await this.manager.set(KEY_PREFIX + sessionId, true, {
      ttl: ttlSeconds,
      tags: [TAG],
    });
    return stored.ok ? ok(undefined) : err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));
  }

  /**
   * @method isRevoked
   * @description Reads whether the marker of a session is stored.
   * @param sessionId - The session to look up
   * @returns Whether the marker is stored; TRANSIENT_FAILURE when Redis did not answer. The
   *   manager logs why
   */
  async isRevoked(sessionId: string): Promise<Result<boolean, RegisteredError>> {
    const held = await this.manager.has(KEY_PREFIX + sessionId);
    return held.ok ? held : err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));
  }
}
