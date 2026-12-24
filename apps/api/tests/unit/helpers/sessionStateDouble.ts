/**
 * @file sessionStateDouble.ts
 * @description A `SessionStatePort` double that answers what a case gives it and records what it
 *              was asked. A suite registers it in its own container, so the guard runs whole and
 *              only the store is replaced.
 * @layer infrastructure
 */
import { ok, type RegisteredError, type Result } from "@shared/types";
import {
  SESSION_STATE,
  type SessionState,
  type SessionStatePort,
  type SessionStateQuery,
} from "@ports/core";
import type { Container } from "../../../src/infrastructure/container/Container.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";

/** The double, with the queries it was read with. */
export interface SessionStateDouble extends SessionStatePort {
  readonly queries: SessionStateQuery[];
}

/**
 * The session a suite's tokens name when the case is not about sessions. It exists only for a
 * container `registerLiveSessions` was called on: without that call the guard answers 503.
 */
export const FIXTURE_SESSION_ID = "fixture-session";

/**
 * @function registerLiveSessions
 * @description Makes every session live in one test container, an administrator's and a Member's,
 *   for a suite that runs the real guards and whose cases are not about sessions.
 * @param container - The suite's own container
 */
export function registerLiveSessions(container: Pick<Container, "registerInstance">): void {
  container.registerInstance(TOKENS.AdminSessionState, makeSessionStateDouble());
  container.registerInstance(TOKENS.CustomerSessionState, makeSessionStateDouble());
}

/**
 * @function makeSessionStateDouble
 * @description Builds the double.
 * @param answer - What every read answers; an open session of an active subject by default
 * @returns The double
 */
export function makeSessionStateDouble(
  answer: Result<SessionState, RegisteredError> = ok(SESSION_STATE.LIVE)
): SessionStateDouble {
  const queries: SessionStateQuery[] = [];
  return {
    queries,
    read: async (query) => {
      queries.push(query);
      return answer;
    },
  };
}
