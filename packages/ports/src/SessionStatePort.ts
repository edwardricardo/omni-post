/**
 * @file SessionStatePort.ts
 * @description Port the authentication guards read on every request: whether the session an access
 *              token names is still open, and whether its subject is still the one the token
 *              describes. A signature proves who issued a token; only this read proves that nothing
 *              ended it since.
 * @layer domain
 */

import type { RegisteredError, Result } from "@shared/types";

/** The state of a session, and of its subject, at the moment of the read. */
export const SESSION_STATE = {
  /** The session is open and its subject is active, with the role the token carries. */
  LIVE: "LIVE",
  /** No open session of that subject has the id: it was closed, it expired or it never was. */
  SESSION_CLOSED: "SESSION_CLOSED",
  /** The subject exists and is deactivated. */
  SUBJECT_INACTIVE: "SUBJECT_INACTIVE",
  /** The subject no longer exists. */
  SUBJECT_GONE: "SUBJECT_GONE",
  /** The subject holds another role than the one the token carries. */
  ROLE_CHANGED: "ROLE_CHANGED",
} as const;

/** One state of `SESSION_STATE`. */
export type SessionState = (typeof SESSION_STATE)[keyof typeof SESSION_STATE];

/** What a verified access token claims, to be compared with what the store holds. */
export interface SessionStateQuery {
  /** The token's `sid`. */
  readonly sessionId: string;
  /** The token's subject. */
  readonly subjectId: string;
  /** The role the token carries, as its kind of subject identifies one. */
  readonly role: string;
  /** The Organization the token carries; absent for a subject that belongs to none. */
  readonly accountId?: string;
}

/** Reads the state of a session. */
export interface SessionStatePort {
  /**
   * Read the state of the session a verified access token names. The answer is read from the
   * store of record each time and never from a cached copy.
   *
   * @param query - What the token claims
   * @returns The state; the `err` arm means the store did not answer, which says nothing of the
   *          session, so a caller refuses the request and never takes it for `LIVE`
   */
  read(query: SessionStateQuery): Promise<Result<SessionState, RegisteredError>>;
}
