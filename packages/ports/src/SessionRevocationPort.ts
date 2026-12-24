/**
 * @file SessionRevocationPort.ts
 * @description Port for the marker a closed session leaves until its tokens can no longer be
 *              presented. It has lock semantics and not cache semantics: "the session is not
 *              revoked" and "the store did not answer" are two different answers, since a caller
 *              that took the second for the first would admit a session that was closed.
 * @layer domain
 */

import type { RegisteredError, Result } from "@shared/types";

/** Writes and reads the marker of a closed session. */
export interface SessionRevocationPort {
  /**
   * Mark a session as revoked. Marking one twice changes nothing but the marker's expiry.
   *
   * @param sessionId - The session that ends
   * @param ttlSeconds - How long the marker is kept, in whole seconds: at least the life of the
   *                     longest-lived token the session issued
   * @returns `ok` once the marker is stored; the `err` arm means the store did not take it, so
   *          the session is not known to have ended
   */
  revoke(sessionId: string, ttlSeconds: number): Promise<Result<void, RegisteredError>>;

  /**
   * Say whether a session was revoked.
   *
   * @param sessionId - The session to look up
   * @returns Whether the marker is stored; the `err` arm means the store did not answer, and a
   *          caller refuses the session
   */
  isRevoked(sessionId: string): Promise<Result<boolean, RegisteredError>>;
}
