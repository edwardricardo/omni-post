/**
 * @file TokenService.ts
 * @description Handles JWT token generation and verification for admin authentication
 *              including access tokens, refresh tokens, and expiration handling.
 * @layer infrastructure
 */

import jwt, { type Algorithm } from "jsonwebtoken";
import { ok, err, type Result } from "@shared/types";
import type {
  AdminUserProfile,
  AccessTokenPayload,
  RefreshTokenPayload,
  AuthErrorCode,
} from "./adminAuthTypes.js";
import { adminAuthConfig } from "./adminAuthConfig.js";

/**
 * The one algorithm the administrators' tokens are signed with and verified under. The verifier
 * names it instead of taking the token's own header at its word: RFC 8725 §3.1, "Perform Algorithm
 * Verification", https://datatracker.ietf.org/doc/html/rfc8725#section-3.1
 */
const ALGORITHM: Algorithm = "HS256";

/** Whether an access token names the session it was issued in; without one it is invalid. */
function namesSession({ sid }: { readonly sid?: unknown }): boolean {
  return typeof sid === "string" && sid.length > 0;
}

export class TokenService {
  /**
   * @method generateAccessToken
   * @description Signs an administrator's access token, bound to the session it is issued in.
   * @param user - The administrator's profile, whose id, e-mail, name and role the token carries
   * @param sessionId - The session the token belongs to, its `sid`
   * @param deviceId - The device the session was opened from, when known
   * @param sessionTimeoutMinutes - The token's lifetime, 15 minutes when absent
   * @returns The signed token
   */
  generateAccessToken(
    user: AdminUserProfile,
    sessionId: string,
    deviceId?: string,
    sessionTimeoutMinutes?: number
  ): string {
    const expirySeconds = (sessionTimeoutMinutes ?? 15) * 60;
    const payload: AccessTokenPayload = {
      sub: user.id,
      sid: sessionId,
      email: user.email,
      name: user.name,
      role: user.role,
      type: "access",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + expirySeconds,
      ...(deviceId && { deviceId }),
    };

    return jwt.sign(payload, adminAuthConfig.jwt.accessTokenSecret, {
      algorithm: ALGORITHM,
      issuer: adminAuthConfig.jwt.issuer,
      audience: adminAuthConfig.jwt.audience,
    });
  }

  /**
   * @method generateRefreshToken
   * @description Signs the refresh token of a session, which lives 30 days when the session is
   *   remembered and 7 otherwise.
   * @param userId - The administrator the session belongs to
   * @param sessionId - The session the token renews
   * @param rememberMe - Whether the token takes the longer lifetime
   * @param deviceId - The device the session was opened from, when known
   * @returns The signed token
   */
  generateRefreshToken(
    userId: string,
    sessionId: string,
    rememberMe: boolean,
    deviceId?: string
  ): string {
    const expirationDays = rememberMe ? 30 : 7;
    const payload: RefreshTokenPayload = {
      sub: userId,
      sessionId,
      type: "refresh",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + expirationDays * 24 * 60 * 60,
      ...(deviceId && { deviceId }),
    };

    return jwt.sign(payload, adminAuthConfig.jwt.refreshTokenSecret, {
      algorithm: ALGORITHM,
      issuer: adminAuthConfig.jwt.issuer,
      audience: adminAuthConfig.jwt.audience,
    });
  }

  /**
   * @method verifyAccessToken
   * @description Verifies an access token's signature, algorithm, issuer, audience, expiry and
   *   kind, and that it names a session. It does not say whether that session is still open.
   * @param token - The token presented
   * @returns The token's claims; `TOKEN_EXPIRED` when only its lifetime has passed, otherwise
   *   `INVALID_TOKEN`
   */
  verifyAccessToken(token: string): Result<AccessTokenPayload, AuthErrorCode> {
    try {
      const decoded = jwt.verify(token, adminAuthConfig.jwt.accessTokenSecret, {
        algorithms: [ALGORITHM],
        issuer: adminAuthConfig.jwt.issuer,
        audience: adminAuthConfig.jwt.audience,
      }) as AccessTokenPayload;

      if (decoded.type !== "access" || !namesSession(decoded)) {
        return err("INVALID_TOKEN");
      }

      return ok(decoded);
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        return err("TOKEN_EXPIRED");
      }
      return err("INVALID_TOKEN");
    }
  }

  /**
   * @method verifyRefreshToken
   * @description Verifies a refresh token's signature, algorithm, issuer, audience, expiry and
   *   kind.
   * @param token - The token presented
   * @returns The token's claims; `TOKEN_EXPIRED` when only its lifetime has passed, otherwise
   *   `INVALID_TOKEN`
   */
  verifyRefreshToken(token: string): Result<RefreshTokenPayload, AuthErrorCode> {
    try {
      const decoded = jwt.verify(token, adminAuthConfig.jwt.refreshTokenSecret, {
        algorithms: [ALGORITHM],
        issuer: adminAuthConfig.jwt.issuer,
        audience: adminAuthConfig.jwt.audience,
      }) as RefreshTokenPayload;

      if (decoded.type !== "refresh") {
        return err("INVALID_TOKEN");
      }

      return ok(decoded);
    } catch (error) {
      if (error instanceof jwt.TokenExpiredError) {
        return err("TOKEN_EXPIRED");
      }
      return err("INVALID_TOKEN");
    }
  }
}
