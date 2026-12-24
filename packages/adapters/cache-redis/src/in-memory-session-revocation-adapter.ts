/**
 * @file in-memory-session-revocation-adapter.ts
 * @description In-process implementation of `SessionRevocationPort`, for unit tests: it needs no
 *              Redis and always answers. Each process keeps its own markers, so production uses
 *              the Redis adapter.
 * @layer infrastructure
 */

import { ok, type Result } from "@shared/types";
import type { SessionRevocationPort } from "@ports/core";

export class InMemorySessionRevocationAdapter implements SessionRevocationPort {
  /** When each session's marker expires, by session. */
  private readonly expiries = new Map<string, number>();

  /**
   * @method revoke
   * @description Keeps the marker of a session until its TTL passes.
   * @param sessionId - The session that ends
   * @param ttlSeconds - How long the marker is kept, in whole seconds
   * @returns Always `ok`
   */
  async revoke(sessionId: string, ttlSeconds: number): Promise<Result<void, never>> {
    this.expiries.set(sessionId, Date.now() + ttlSeconds * 1000);
    return ok(undefined);
  }

  /**
   * @method isRevoked
   * @description Reads whether an unexpired marker of a session is kept.
   * @param sessionId - The session to look up
   * @returns Whether it is; never the `err` arm
   */
  async isRevoked(sessionId: string): Promise<Result<boolean, never>> {
    return ok((this.expiries.get(sessionId) ?? 0) > Date.now());
  }
}
