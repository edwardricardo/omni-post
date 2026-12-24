/**
 * @file PrismaAdminSessionStateAdapter.ts
 * @description `SessionStatePort` over the administrators' sessions: one read of the
 *              `AdminSession` row by its primary key, with its administrator's active flag and role
 *              name. It reads the database on every call and keeps nothing.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import { COMMON_ERRORS, RegisteredError, err, ok, type Result } from "@shared/types";
import {
  SESSION_STATE,
  type SessionState,
  type SessionStatePort,
  type SessionStateQuery,
} from "@ports/core";
import { createLogger } from "../../lib/logger.js";

const logger = createLogger("admin-session-state");

/** Exactly what the decision reads of the session and of its administrator. */
const SESSION_FIELDS = {
  isActive: true,
  expiresAt: true,
  userId: true,
  user: { select: { isActive: true, role: { select: { name: true } } } },
} as const;

/**
 * @class PrismaAdminSessionStateAdapter
 * @description Reads the state of an administrator's session. An administrator that no longer
 *   exists took its sessions with it, so it answers `SESSION_CLOSED`.
 */
export class PrismaAdminSessionStateAdapter implements SessionStatePort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method read
   * @description Reads the session's row and compares it with what the token claims.
   * @param query - The token's session, subject and role name
   * @returns The state; TRANSIENT_FAILURE carrying what the client raised when the database did
   *   not answer
   */
  async read(query: SessionStateQuery): Promise<Result<SessionState, RegisteredError>> {
    try {
      const session = await this.prisma.adminSession.findUnique({
        where: { id: query.sessionId },
        select: SESSION_FIELDS,
      });
      if (
        session === null ||
        session.userId !== query.subjectId ||
        !session.isActive ||
        session.expiresAt <= new Date()
      ) {
        return ok(SESSION_STATE.SESSION_CLOSED);
      }
      if (!session.user.isActive) {
        return ok(SESSION_STATE.SUBJECT_INACTIVE);
      }
      return ok(
        session.user.role.name === query.role ? SESSION_STATE.LIVE : SESSION_STATE.ROLE_CHANGED
      );
    } catch (error: unknown) {
      logger.error(
        { err: error, layer: "infrastructure", operation: "readAdminSessionState" },
        "The state of an administrator's session could not be read"
      );
      const cause = error instanceof Error ? error : undefined;
      return err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE, { cause }));
    }
  }
}
