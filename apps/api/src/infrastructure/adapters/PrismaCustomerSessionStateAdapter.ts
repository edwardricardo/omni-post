/**
 * @file PrismaCustomerSessionStateAdapter.ts
 * @description `SessionStatePort` over the Members' sessions: the marker a sign-out leaves, then
 *              one read of the Member's row. No table holds a Member's session, so the marker is
 *              the only record of its end. Nothing is kept between two calls.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import { COMMON_ERRORS, RegisteredError, err, ok, type Result } from "@shared/types";
import {
  SESSION_STATE,
  type SessionRevocationPort,
  type SessionState,
  type SessionStatePort,
  type SessionStateQuery,
} from "@ports/core";
import { createLogger } from "../../lib/logger.js";

const logger = createLogger("customer-session-state");

/**
 * @class PrismaCustomerSessionStateAdapter
 * @description Reads the state of a Member's session. The row is read through the guarded client
 *   under the tenant context its caller has bound, and its predicate names the Organization the
 *   token carries too, so a Member of one Organization is never found under another.
 */
export class PrismaCustomerSessionStateAdapter implements SessionStatePort {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly revocations: SessionRevocationPort
  ) {}

  /**
   * @method read
   * @description Reads the session's marker and, when there is none, the Member's row, and
   *   compares the row with what the token claims.
   * @param query - The token's session, subject, role id and Organization
   * @returns The state; TRANSIENT_FAILURE when the marker's store or the database did not answer
   */
  async read(query: SessionStateQuery): Promise<Result<SessionState, RegisteredError>> {
    const revoked = await this.revocations.isRevoked(query.sessionId);
    if (!revoked.ok) {
      return revoked;
    }
    if (revoked.value) {
      return ok(SESSION_STATE.SESSION_CLOSED);
    }
    if (query.accountId === undefined) {
      return ok(SESSION_STATE.SUBJECT_GONE);
    }
    try {
      const member = await this.prisma.customerUser.findFirst({
        where: { id: query.subjectId, accountId: query.accountId, deletedAt: null },
        select: { isActive: true, roleId: true },
      });
      if (member === null) {
        return ok(SESSION_STATE.SUBJECT_GONE);
      }
      if (!member.isActive) {
        return ok(SESSION_STATE.SUBJECT_INACTIVE);
      }
      // A Member may hold no role; the sign-in writes an empty id in its token then.
      const role = member.roleId ?? "";
      return ok(role === query.role ? SESSION_STATE.LIVE : SESSION_STATE.ROLE_CHANGED);
    } catch (error: unknown) {
      logger.error(
        { err: error, layer: "infrastructure", operation: "readCustomerSessionState" },
        "The state of a Member's session could not be read"
      );
      const cause = error instanceof Error ? error : undefined;
      return err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE, { cause }));
    }
  }
}
