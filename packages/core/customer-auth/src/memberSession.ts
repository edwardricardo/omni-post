/**
 * @file memberSession.ts
 * @description The tokens of a Member's session. Both name the one session they are issued in, so
 *              a sign-out that closes it ends them together; signing them in one place keeps a use
 *              case from issuing one without the other's session.
 * @layer application
 */

import { randomBytes } from "crypto";
import type { CustomerUser } from "@core/domain/entities/CustomerUser.js";
import type { CustomerTokenService } from "@core/domain/repositories/CustomerTokenService.js";

/** The access token and the refresh token of one session. */
interface MemberSessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

/** What the tokens state of the Member. */
type TokenSubject = Pick<CustomerUser, "id" | "accountId" | "roleId" | "roleName" | "permissions">;

/**
 * @function newSessionId
 * @description Creates the id of a session: 128 random bits, so that knowing one says nothing of
 *   another.
 * @returns The id, in hexadecimal
 */
export function newSessionId(): string {
  return randomBytes(16).toString("hex");
}

/**
 * @function signMemberSession
 * @description Signs both tokens of a session for a Member.
 * @param tokens - The token service
 * @param member - The Member the session belongs to
 * @param sessionId - The session: a new one at a sign-in, the one presented at a renewal
 * @returns The two tokens
 */
export function signMemberSession(
  tokens: Pick<CustomerTokenService, "signAccessToken" | "signRefreshToken">,
  member: TokenSubject,
  sessionId: string
): MemberSessionTokens {
  return {
    accessToken: tokens.signAccessToken({
      sub: member.id,
      sid: sessionId,
      accountId: member.accountId,
      roleId: member.roleId,
      roleName: member.roleName,
      permissions: [...member.permissions],
    }),
    refreshToken: tokens.signRefreshToken(member.id, sessionId),
  };
}
