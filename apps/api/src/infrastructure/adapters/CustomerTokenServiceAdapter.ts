/**
 * @file CustomerTokenServiceAdapter.ts
 * @description Infrastructure adapter implementing `CustomerTokenService` by
 *              delegating to the canonical JWT helpers in `auth/customerJwt`.
 *              Keeps `jsonwebtoken` confined to that single module (uniform
 *              RFC 8725 algorithm pinning) while exposing a technology-free port
 *              to the application. Verification failures become a typed `Result`
 *              instead of a thrown error.
 * @layer infrastructure
 */

import { type Result, ok, err } from "@shared/types";
import type {
  CustomerTokenService,
  CustomerAccessClaims,
  CustomerRefreshClaims,
  CustomerMfaChallengeClaims,
  TokenVerifyError,
} from "@core/domain/repositories/CustomerTokenService.js";
import {
  signCustomerAccessToken,
  signCustomerRefreshToken,
  verifyCustomerRefreshToken,
  verifyCustomerRefreshTokenToClose,
  signCustomerMfaChallengeToken,
  verifyCustomerMfaChallengeToken,
  type CustomerRefreshPayload,
} from "../../auth/customerJwt.js";

/** The claims a verification returns, or `INVALID_TOKEN` when it throws. */
function claimsOf<T>(verify: () => T): Result<T, TokenVerifyError> {
  try {
    return ok(verify());
  } catch {
    return err("INVALID_TOKEN");
  }
}

/** The claims of a refresh token the application reads. */
function refreshClaimsOf({ sub, sessionId }: CustomerRefreshPayload): CustomerRefreshClaims {
  return { sub, sessionId };
}

/**
 * @class CustomerTokenServiceAdapter
 * @description Pass-through from the `CustomerTokenService` contract to the
 *   module-level customer JWT helper functions.
 */
export class CustomerTokenServiceAdapter implements CustomerTokenService {
  /**
   * @method signAccessToken
   * @description Signs an access token bound to the session the claims name.
   * @param claims - The Member's claims and session
   * @returns The signed token
   */
  signAccessToken(claims: CustomerAccessClaims): string {
    return signCustomerAccessToken({
      sub: claims.sub,
      sid: claims.sid,
      accountId: claims.accountId,
      roleId: claims.roleId,
      roleName: claims.roleName,
      permissions: claims.permissions,
    });
  }

  /**
   * @method signRefreshToken
   * @description Signs the refresh token of a session.
   * @param userId - The Member the session belongs to
   * @param sessionId - The session the token renews
   * @returns The signed token
   */
  signRefreshToken(userId: string, sessionId: string): string {
    return signCustomerRefreshToken(userId, sessionId);
  }

  /**
   * @method verifyRefreshToken
   * @description Verifies a refresh token's signature, expiry and kind.
   * @param token - The token presented
   * @returns The claims, or `INVALID_TOKEN`
   */
  verifyRefreshToken(token: string): Result<CustomerRefreshClaims, TokenVerifyError> {
    return claimsOf(() => refreshClaimsOf(verifyCustomerRefreshToken(token)));
  }

  /**
   * @method verifyRefreshTokenToClose
   * @description Verifies a refresh token's signature and kind, whether or not it has expired.
   * @param token - The token presented
   * @returns The claims, or `INVALID_TOKEN`
   */
  verifyRefreshTokenToClose(token: string): Result<CustomerRefreshClaims, TokenVerifyError> {
    return claimsOf(() => refreshClaimsOf(verifyCustomerRefreshTokenToClose(token)));
  }

  /**
   * @method signMfaChallengeToken
   * @description Signs the challenge of a sign-in that needs a second factor.
   * @param claims - The challenge's claims
   * @returns The signed token
   */
  signMfaChallengeToken(claims: CustomerMfaChallengeClaims): string {
    return signCustomerMfaChallengeToken({
      sub: claims.sub,
      accountId: claims.accountId,
      jti: claims.jti,
      iph: claims.iph,
      uah: claims.uah,
    });
  }

  /**
   * @method verifyMfaChallengeToken
   * @description Verifies a challenge's signature, expiry, audience and kind.
   * @param token - The token presented
   * @returns The claims, or `INVALID_TOKEN`
   */
  verifyMfaChallengeToken(token: string): Result<CustomerMfaChallengeClaims, TokenVerifyError> {
    return claimsOf(() => {
      const { sub, accountId, jti, iph, uah } = verifyCustomerMfaChallengeToken(token);
      return { sub, accountId, jti, iph, uah };
    });
  }
}
