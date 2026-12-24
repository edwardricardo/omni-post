/**
 * @file customerJwt.ts
 * @description JWT signing and verification utilities for customer-facing authentication.
 *   Uses a separate secret from admin JWT to ensure token isolation between
 *   admin and customer auth domains.
 * @layer infrastructure
 */

import jwt, { type Algorithm } from "jsonwebtoken";

import { env } from "../config/env.js";
import { CUSTOMER_MFA_CHALLENGE_TTL_SECONDS } from "@core/domain/repositories/CustomerTokenService.js";

/**
 * The one algorithm the customers' tokens are signed with and verified under. The verifiers name
 * it instead of taking the token's own header at its word: RFC 8725 §3.1, "Perform Algorithm
 * Verification", https://datatracker.ietf.org/doc/html/rfc8725#section-3.1
 */
const ALGORITHM: Algorithm = "HS256";

/**
 * Payload embedded in customer access tokens.
 */
export interface CustomerJwtPayload {
  /** CustomerUser.id */
  sub: string;
  /** The session the token was issued in, the id its refresh token carries as `sessionId` */
  sid: string;
  /** Account ID -- always present for multi-tenant isolation */
  accountId: string;
  /** CustomerRole.id (FK on CustomerUser) */
  roleId: string;
  /** CustomerRole.name (denormalised for fast checks: "OWNER", "MANAGER", etc.) */
  roleName: string;
  /** Permission strings granted by the role at sign time. Snapshot — not refetched
   *  per request. A role change invalidates the previous token (rotate via refresh). */
  permissions: readonly string[];
  /** Discriminator to reject admin tokens */
  type: "customer";
}

/**
 * Payload embedded in customer refresh tokens.
 */
export interface CustomerRefreshPayload {
  sub: string;
  sessionId: string;
  type: "customer-refresh";
}

/**
 * Payload embedded in a customer login MFA challenge token — the 4th customer
 * token kind. Carries hash-only IP/UA binding (`iph`/`uah`) and the single-use
 * `jti` consumed server-side at step 2.
 */
export interface CustomerMfaChallengePayload {
  /** CustomerUser.id */
  sub: string;
  /** Account ID — keeps the step-2 lookup tenant-explicit */
  accountId: string;
  /** 128-bit single-use id, consumed from the challenge store at step 2 */
  jti: string;
  /** SHA-256 hex of the trusted client IP (hash-only: token reaches the browser) */
  iph: string;
  /** SHA-256 hex of the raw user-agent (hash-only: token reaches the browser) */
  uah: string;
  /** Discriminator to reject access/refresh tokens */
  type: "customer-mfa-challenge";
}

const CUSTOMER_JWT_SECRET = env.CUSTOMER_JWT_SECRET;
const CUSTOMER_JWT_EXPIRY = 15 * 60; // 15 minutes

/**
 * Dedicated audience for the login MFA challenge. Distinct from the access
 * token's `omnipost-customer-api` so a challenge and an access token are
 * cryptographically non-interchangeable: each verifier's `aud` check rejects
 * the other kind before the payload `type` discriminator is even read.
 */
const CUSTOMER_MFA_CHALLENGE_AUDIENCE = "omnipost-customer-mfa";

/** Whether an access token names the session it was issued in; without one it is invalid. */
function namesSession({ sid }: { readonly sid?: unknown }): boolean {
  return typeof sid === "string" && sid.length > 0;
}

/**
 * @function signCustomerAccessToken
 * @description Creates a short-lived access token for a customer user, bound to the session it is
 *   issued in.
 * @param payload - The token's claims, its session among them
 * @returns The signed token
 */
export function signCustomerAccessToken(payload: Omit<CustomerJwtPayload, "type">): string {
  return jwt.sign({ ...payload, type: "customer" }, CUSTOMER_JWT_SECRET, {
    algorithm: ALGORITHM,
    expiresIn: CUSTOMER_JWT_EXPIRY,
    issuer: "omnipost-customer",
    audience: "omnipost-customer-api",
  });
}

/**
 * @function verifyCustomerToken
 * @description Verifies and decodes a customer access token. It throws for a token that does not
 *   verify, is of another kind or names no session. It does not say whether that session is still
 *   open.
 * @param token - The token presented
 * @returns The token's claims
 */
export function verifyCustomerToken(token: string): CustomerJwtPayload {
  const decoded = jwt.verify(token, CUSTOMER_JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: "omnipost-customer",
    audience: "omnipost-customer-api",
  }) as CustomerJwtPayload;

  if (decoded.type !== "customer" || !namesSession(decoded)) {
    throw new Error("Not a customer token that names its session");
  }

  return decoded;
}

/**
 * @function signCustomerRefreshToken
 * @description Creates a long-lived refresh token (7 days) for session renewal.
 * @param userId - The customer user the session belongs to
 * @param sessionId - The session the token renews
 * @returns The signed token
 */
export function signCustomerRefreshToken(userId: string, sessionId: string): string {
  return jwt.sign({ sub: userId, sessionId, type: "customer-refresh" }, CUSTOMER_JWT_SECRET, {
    algorithm: ALGORITHM,
    expiresIn: "7d",
  });
}

/** The claims of a refresh token under the given expiry rule; it throws for any other token. */
function verifiedRefreshPayload(token: string, ignoreExpiration: boolean): CustomerRefreshPayload {
  const decoded = jwt.verify(token, CUSTOMER_JWT_SECRET, {
    algorithms: [ALGORITHM],
    ignoreExpiration,
  }) as CustomerRefreshPayload;

  if (decoded.type !== "customer-refresh") {
    throw new Error("Not a customer refresh token");
  }

  return decoded;
}

/**
 * @function verifyCustomerRefreshToken
 * @description Verifies and decodes a customer refresh token. It throws for a token that does not
 *   verify, has expired or is of another kind.
 * @param token - The token presented
 * @returns The token's claims
 */
export function verifyCustomerRefreshToken(token: string): CustomerRefreshPayload {
  return verifiedRefreshPayload(token, false);
}

/**
 * @function verifyCustomerRefreshTokenToClose
 * @description Verifies and decodes a customer refresh token whether or not it has expired, for the
 *   sign-out alone: the session it names may have a newer token that still renews it. It throws for
 *   a token that does not verify or is of another kind.
 * @param token - The token presented
 * @returns The token's claims
 */
export function verifyCustomerRefreshTokenToClose(token: string): CustomerRefreshPayload {
  return verifiedRefreshPayload(token, true);
}

/**
 * @function signCustomerMfaChallengeToken
 * @description Creates a short-lived (180s) customer login MFA challenge token.
 *   Pins issuer + a DEDICATED audience so it cannot be presented as an access or
 *   refresh token. Same HS256 secret as the other customer kinds — the single
 *   issuer IS the single verifier, so asymmetric keys buy nothing.
 * @param payload - The challenge's claims
 * @returns The signed token
 */
export function signCustomerMfaChallengeToken(
  payload: Omit<CustomerMfaChallengePayload, "type">
): string {
  return jwt.sign({ ...payload, type: "customer-mfa-challenge" }, CUSTOMER_JWT_SECRET, {
    algorithm: ALGORITHM,
    expiresIn: CUSTOMER_MFA_CHALLENGE_TTL_SECONDS,
    issuer: "omnipost-customer",
    audience: CUSTOMER_MFA_CHALLENGE_AUDIENCE,
  });
}

/**
 * @function verifyCustomerMfaChallengeToken
 * @description Verifies and decodes a customer login MFA challenge token. Pins
 *   the algorithm (HS256), issuer, and the dedicated audience, then re-checks the
 *   payload `type` — an access/refresh token fails the `aud` check first, a
 *   token of any other `type` is rejected explicitly. It throws for a token it refuses.
 * @param token - The token presented
 * @returns The challenge's claims
 */
export function verifyCustomerMfaChallengeToken(token: string): CustomerMfaChallengePayload {
  const decoded = jwt.verify(token, CUSTOMER_JWT_SECRET, {
    algorithms: [ALGORITHM],
    issuer: "omnipost-customer",
    audience: CUSTOMER_MFA_CHALLENGE_AUDIENCE,
  }) as CustomerMfaChallengePayload;

  if (decoded.type !== "customer-mfa-challenge") {
    throw new Error("Not a customer MFA challenge token");
  }

  return decoded;
}
