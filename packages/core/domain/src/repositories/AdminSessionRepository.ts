/**
 * @file AdminSessionRepository.ts
 * @description Repository port of the administrators' sessions: the write of a session's
 *              refresh-token hash and the revocation of every session of one administrator.
 * @layer domain
 */

/**
 * Why code ended an administrator's session, as each ended session stores it in `revokeReason`:
 * the operation's name in upper snake case. The vocabulary is closed, so one operation always
 * stores one name.
 */
export const ADMIN_SESSION_REVOKE_REASONS = {
  /** The administrator changed the password, as required or by choice. */
  PASSWORD_CHANGED: "PASSWORD_CHANGED",
  /** A password reset was completed. */
  PASSWORD_RESET: "PASSWORD_RESET",
  /** The operator command re-issued the single-use password. */
  PASSWORD_REISSUED: "PASSWORD_REISSUED",
  /** Another administrator ended every session of the account. */
  ADMIN_REVOKED: "ADMIN_REVOKED",
  /** The account was suspended. */
  ACCOUNT_SUSPENDED: "ACCOUNT_SUSPENDED",
  /** The administrator signed out. */
  USER_LOGOUT: "USER_LOGOUT",
  /** The administrator ended one of its own sessions. Stored rows may carry it; no operation writes it. */
  USER_REVOKED: "USER_REVOKED",
  /** The session expired or went inactive for too long. */
  SESSION_EXPIRED: "SESSION_EXPIRED",
  /** A new session pushed the administrator over its limit of concurrent sessions. */
  MAX_SESSIONS_EXCEEDED: "MAX_SESSIONS_EXCEEDED",
} as const;

/** One reason of `ADMIN_SESSION_REVOKE_REASONS`. */
export type AdminSessionRevokeReason =
  (typeof ADMIN_SESSION_REVOKE_REASONS)[keyof typeof ADMIN_SESSION_REVOKE_REASONS];

/**
 * Port interface for admin session persistence.
 *
 * Consumers receive this interface via constructor injection —
 * they never import a concrete Prisma implementation directly.
 */
export interface AdminSessionRepository {
  /**
   * Rotate the stored refresh-token hash for a session.
   *
   * @param id - AdminSession primary key
   * @param refreshTokenHash - New SHA-256 hex digest of the refresh token
   */
  updateRefreshTokenHash(id: string, refreshTokenHash: string): Promise<void>;

  /**
   * Revoke every active session belonging to a user, recording why on each.
   *
   * @param userId - Owning AdminUser id
   * @param reason - Why the sessions end, stored as each session's `revokeReason`: one reason
   *                 of `ADMIN_SESSION_REVOKE_REASONS`
   * @returns Count of sessions revoked
   */
  revokeAllForUser(userId: string, reason: AdminSessionRevokeReason): Promise<number>;
}
