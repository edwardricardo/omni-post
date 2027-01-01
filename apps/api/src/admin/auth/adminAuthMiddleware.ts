/**
 * @file adminAuthMiddleware.ts
 * @description Fastify middleware for protecting admin routes: the guard of a signed-in
 *              administrator, the address check of the routes an administrator calls with no
 *              session, the role check and the rate limit.
 * @layer infrastructure
 */

import type { FastifyRequest, FastifyReply } from "fastify";
import type { RateLimiterPort } from "@ports/core";
import type { AdminAuthService } from "./AdminAuthService.js";
import { env } from "../../config/env.js";
import { TOKENS } from "../../infrastructure/container/types.js";
import { resolveClientIp } from "../../security/resolveClientIp.js";
import { sendProblem } from "../../lib/errors/sendProblem.js";
import {
  ADMISSION,
  admitAdministrator,
  admitAdministratorAddress,
  type AdministratorAdmission,
  type RefusedAccess,
} from "../../auth/sessionStateGuard.js";
import type { AuthContext, AuthErrorCode } from "./adminAuthTypes.js";

// ============================================================================
// Augment Fastify Request with auth context
// ============================================================================

declare module "fastify" {
  interface FastifyRequest {
    auth?: AuthContext;
  }
}

// ============================================================================
// Authentication Middleware
// ============================================================================

/**
 * Extract bearer token from Authorization header
 */
function extractBearerToken(request: FastifyRequest): string | null {
  const authHeader = request.headers.authorization;

  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }

  return authHeader.substring(7); // Remove "Bearer " prefix
}

/** Answers a refusal in the one body every refusal of these guards has. */
async function refuse(
  reply: FastifyReply,
  status: 401 | 403,
  { code, message }: { readonly code: string; readonly message: string }
): Promise<void> {
  await reply.status(status).send({ ok: false, error: { code, message } });
}

/**
 * @function answerRefusedAccess
 * @description Answers a request the admission of an administrator refused for the request itself:
 *   403 with the refusal's code, or 503 when a store did not answer.
 * @param request - The refused request
 * @param reply - The reply the refusal is sent on
 * @param refused - What the admission decided
 */
export async function answerRefusedAccess(
  request: FastifyRequest,
  reply: FastifyReply,
  refused: RefusedAccess
): Promise<void> {
  if (refused.outcome === ADMISSION.UNANSWERED) {
    await sendProblem(request, reply, refused.error, request.log);
    return;
  }
  await refuse(reply, 403, refused.refusal);
}

/**
 * @function requireAdministratorAddress
 * @description Requires an address the administration accepts, on a route that opens, renews or
 *   changes an administrator's credential for a caller who holds no session. It runs ahead of the
 *   route's rate limit, so a refused address spends none of an accepted one's attempts.
 * @param request - The incoming request
 * @param reply - The reply, used to answer when the request is refused
 */
export async function requireAdministratorAddress(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const admission = await admitAdministratorAddress(request);
  if (admission.outcome !== ADMISSION.ADMITTED) {
    await answerRefusedAccess(request, reply, admission);
  }
}

/**
 * @description Requires an administrator's access token that the admission accepts: it verifies the
 *   bearer token, and the auth context is attached to the request only once its session is live,
 *   its address accepted and, when it changes state, its CSRF token found to be the session's. A
 *   missing, invalid or expired token, and a closed session, an inactive administrator or a
 *   changed role, are answered 401; an address outside the allowlist, and a CSRF token that is
 *   missing or is not the session's, 403; a store that does not answer, 503.
 * @param request - The incoming request, whose `Authorization` header carries the bearer token
 * @param reply - The reply, used to answer when the request is refused
 * @example
 * fastify.addHook("onRequest", requireAdminAuth);
 */
export async function requireAdminAuth(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const token = extractBearerToken(request);

  if (!token) {
    return reply.status(401).send({
      ok: false,
      error: {
        code: "INVALID_TOKEN",
        message: "Authentication required. Please provide a valid access token.",
      },
    });
  }

  // Resolve AdminAuthService from the request's server container — this is a
  // free middleware function, so it receives DI dependencies via request.server
  // rather than constructor injection.
  const adminAuthService = request.server.container?.resolve<AdminAuthService>(
    TOKENS.AdminAuthService
  );
  if (!adminAuthService) {
    return reply.status(401).send({
      ok: false,
      error: { code: "INVALID_TOKEN", message: "Authentication service unavailable." },
    });
  }

  const verified = adminAuthService.verifyAccessToken(token);
  const admission: AdministratorAdmission = verified.ok
    ? await admitAdministrator(request, verified.value)
    : { outcome: ADMISSION.REFUSED, code: verified.error };

  if (admission.outcome === ADMISSION.FORBIDDEN || admission.outcome === ADMISSION.UNANSWERED) {
    return answerRefusedAccess(request, reply, admission);
  }

  if (admission.outcome === ADMISSION.REFUSED) {
    const errorMessages: Record<AuthErrorCode, string> = {
      TOKEN_EXPIRED: "Access token has expired. Please refresh your token.",
      INVALID_TOKEN: "Invalid access token. Please login again.",
      INVALID_CREDENTIALS: "Invalid credentials",
      ACCOUNT_LOCKED: "Account is locked",
      ACCOUNT_INACTIVE: "Account is inactive",
      EMAIL_NOT_VERIFIED: "Email not verified",
      MFA_REQUIRED: "MFA required",
      MFA_INVALID: "Invalid MFA token",
      SESSION_EXPIRED: "Session expired",
      SESSION_REVOKED: "Session revoked",
      CSRF_TOKEN_MISMATCH: "CSRF token mismatch",
      PASSWORD_TOO_WEAK: "Password too weak",
      PASSWORD_REUSED: "Password reused",
      PASSWORD_EXPIRED: "Password expired",
      RATE_LIMIT_EXCEEDED: "Rate limit exceeded",
      SUSPICIOUS_ACTIVITY: "Suspicious activity detected",
      PERMISSION_DENIED: "Permission denied",
      USER_NOT_FOUND: "User not found",
      INVALID_REQUEST: "Invalid request",
      INTERNAL_ERROR: "Internal error",
      CONCURRENT_MODIFICATION: "Concurrent modification, retry the request",
      PASSWORD_CHANGE_NOT_REQUIRED: "Password change not required",
      PASSWORD_CHANGE_REQUIRED: "Password change required",
    };

    const errorCode = admission.code;
    return refuse(reply, 401, {
      code: errorCode,
      message: errorMessages[errorCode] || "Authentication failed",
    });
  }
}

// ============================================================================
// Authorization Middleware (Role-Based)
// ============================================================================

/**
 * Require specific admin role(s)
 *
 * Must be used AFTER requireAdminAuth middleware.
 * Returns 403 if user doesn't have required role.
 *
 * Usage:
 * ```typescript
 * fastify.addHook('onRequest', requireAdminAuth);
 * fastify.addHook('onRequest', requireRole(['SUPER_ADMIN']));
 * ```
 */
function requireRole(roles: string | string[]) {
  const allowedRoles = Array.isArray(roles) ? roles : [roles];

  return async function (request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!request.auth) {
      return reply.status(401).send({
        ok: false,
        error: {
          code: "INVALID_TOKEN",
          message: "Authentication required",
        },
      });
    }

    if (!allowedRoles.includes(request.auth.user.role)) {
      return reply.status(403).send({
        ok: false,
        error: {
          code: "PERMISSION_DENIED",
          message: `Access denied. Required role: ${allowedRoles.join(" or ")}`,
        },
      });
    }
  };
}

/**
 * Require SUPER_ADMIN role
 *
 * Convenience wrapper for requireRole(['SUPER_ADMIN'])
 */
export const requireSuperAdmin = requireRole(["SUPER_ADMIN"]);

// ============================================================================
// Rate Limiting Helper
// ============================================================================

/**
 * @function rateLimit
 * @description Builds a rate-limit middleware keyed by request IP + route,
 *              backed by the cross-pod `RateLimiterPort` (token bucket) resolved
 *              from the container. Replies HTTP 429 when the per-window limit is
 *              exceeded. Fail-open when the limiter is unavailable (e.g. tests
 *              without a wired container) so admin auth never hard-blocks on a
 *              limiter outage. It is off while `ENABLE_RATE_LIMITING` is, as the
 *              rules over every route are, which only a test run may ask for.
 * @param maxRequests - Maximum requests allowed inside the window.
 * @param windowMs - Window size in milliseconds.
 * @param bucket - The route pattern whose bucket the route spends, so routes that name one
 *   pattern share one allowance per address; when absent, the bucket is the route's own pattern.
 * @returns Fastify handler middleware.
 */
export function rateLimit(maxRequests: number, windowMs: number, bucket?: string) {
  return async function (request: FastifyRequest, reply: FastifyReply): Promise<void> {
    if (!env.ENABLE_RATE_LIMITING) return;
    const limiter = request.server.container?.resolve<RateLimiterPort>(TOKENS.HttpRateLimiter);
    if (!limiter) return;

    const key = `admin:${resolveClientIp(request)}:${bucket ?? request.routeOptions.url}`;
    let decision;
    try {
      decision = await limiter.tryConsume(key, {
        capacity: maxRequests,
        refillWindowMs: windowMs,
      });
    } catch {
      // Fail-open: a limiter outage must not block admin auth.
      return;
    }

    if (!decision.allowed) {
      const retryAfter = Math.ceil((decision.retryAfterMs ?? 0) / 1000);
      reply.header("Retry-After", retryAfter.toString());
      return reply.status(429).send({
        ok: false,
        error: {
          code: "RATE_LIMIT_EXCEEDED",
          message: `Too many requests. Please try again in ${retryAfter} seconds.`,
        },
      });
    }
  };
}
