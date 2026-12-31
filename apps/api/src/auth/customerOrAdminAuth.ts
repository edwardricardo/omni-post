/**
 * @file customerOrAdminAuth.ts
 * @description Fastify preHandler that authenticates EITHER a customer (owner) token OR an admin
 *   token, so one route can serve the "admin-or-owner" surface (the account/project restore
 *   endpoints). It delegates to the same verification primitives the two dedicated middlewares use
 *   — `verifyCustomerToken` (customer JWT) and `AdminAuthService.verifyAccessToken` (admin JWT) —
 *   rather than re-implementing token parsing. The two kinds use separate secrets and audiences, so
 *   a token can satisfy at most one: a customer token never verifies as admin and vice versa.
 *
 *   On a customer token it populates `request.customerUser` and binds the tenant context (exactly
 *   like `requireClientAuth`), so downstream tenant-guarded queries run scoped to that account. On
 *   an admin token it populates `request.auth` (like `requireAdminAuth`); the handler is then
 *   responsible for running any tenant-guarded work under `withSystemContext`, because admin auth
 *   binds no tenant scope. When neither verifies it replies 401 and the handler never runs. Each
 *   arm makes the check of the session its dedicated middleware makes, through `admitMember` and
 *   `admitAdministrator`: a session that is no longer live is refused 401, and a store that does
 *   not answer, 503. What the administration asks of the request itself is asked on the admin arm
 *   alone, and refused 403.
 * @layer infrastructure
 */

import type { FastifyRequest, FastifyReply } from "fastify";
import { verifyCustomerToken, type CustomerJwtPayload } from "./customerJwt.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { AdminAuthService } from "../admin/auth/AdminAuthService.js";
import { answerRefusedAccess } from "../admin/auth/adminAuthMiddleware.js";
import type { AuthErrorCode } from "../admin/auth/adminAuthTypes.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { authLogger } from "../lib/logger.js";
import { ADMISSION, admitAdministrator, admitMember } from "./sessionStateGuard.js";

/**
 * @function extractBearerToken
 * @description Reads the bearer credential out of the Authorization header.
 * @param request - The incoming Fastify request.
 * @returns The token string, or null when the header is absent, not a Bearer scheme, or empty.
 */
function extractBearerToken(request: FastifyRequest): string | null {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return null;
  }
  const token = authHeader.substring(7);
  return token.length > 0 ? token : null;
}

/** The claims of a Member's access token, or null for a token that is not one. */
function verifiedMemberClaimsOf(token: string): CustomerJwtPayload | null {
  try {
    return verifyCustomerToken(token);
  } catch {
    // A signature, issuer or audience mismatch: the token may still be an administrator's.
    return null;
  }
}

/** Answers a refused token with 401 and its code. */
async function refuse(reply: FastifyReply, code: AuthErrorCode): Promise<void> {
  await reply.code(401).send({
    ok: false,
    error: { code, message: "Invalid or expired token" },
  });
}

/**
 * @function requireCustomerOrAdminAuth
 * @description Fastify preHandler that accepts a customer OR an admin bearer token. Tries the
 *   customer verifier first (the common self-service case), then the admin verifier. Sets
 *   `request.customerUser` + tenant context for a customer, `request.auth` for an admin, and
 *   replies 401 when neither verifies or the header is absent.
 * @param request - The incoming Fastify request.
 * @param reply - The Fastify reply, used only on the rejection paths.
 * @returns Nothing; returning without sending lets the route handler run.
 */
export async function requireCustomerOrAdminAuth(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const token = extractBearerToken(request);
  if (!token) {
    await reply.code(401).send({
      ok: false,
      error: { code: "INVALID_TOKEN", message: "Authorization token required" },
    });
    return;
  }

  // 1) Customer token (owner self-service). A token that verifies as a Member's is answered here,
  //    refused or not: it is never offered to the administrators' verifier.
  const member = verifiedMemberClaimsOf(token);
  if (member !== null) {
    const admission = await admitMember(request, member);
    if (admission.outcome === ADMISSION.UNANSWERED) {
      await sendProblem(request, reply, admission.error, request.log);
    } else if (admission.outcome === ADMISSION.REFUSED) {
      authLogger.warn({ state: admission.state }, "Customer session refused");
      await refuse(reply, "INVALID_TOKEN");
    }
    return;
  }

  // 2) Admin token (support recovery). Resolve the same service requireAdminAuth
  //    uses, and make the same check of the session; a failed verification is a real 401.
  let code: AuthErrorCode = "INVALID_TOKEN";
  const adminAuthService = request.server.container?.resolve<AdminAuthService>(
    TOKENS.AdminAuthService
  );
  const verified = adminAuthService?.verifyAccessToken(token);
  if (verified?.ok) {
    const admission = await admitAdministrator(request, verified.value);
    if (admission.outcome === ADMISSION.ADMITTED) {
      return;
    }
    if (admission.outcome !== ADMISSION.REFUSED) {
      await answerRefusedAccess(request, reply, admission);
      return;
    }
    code = admission.code;
  }

  authLogger.warn({ code }, "customer-or-admin authentication failed for both token kinds");
  await refuse(reply, code);
}
