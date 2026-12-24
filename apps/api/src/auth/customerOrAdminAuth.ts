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
 *   binds no tenant scope. When neither verifies it replies 401 and the handler never runs. The
 *   admin arm admits a token through `admitAdministrator`, the check `requireAdminAuth` makes: a
 *   session that is no longer live is refused 401 with that guard's code, and a store that does not
 *   answer, 503.
 * @layer infrastructure
 */

import type { FastifyRequest, FastifyReply } from "fastify";
import { verifyCustomerToken } from "./customerJwt.js";
import type { CustomerRequestUser } from "./customerAuthMiddleware.js";
import { enterTenantContext } from "../security/tenantContext.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { AdminAuthService } from "../admin/auth/AdminAuthService.js";
import type { AuthErrorCode } from "../admin/auth/adminAuthTypes.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { authLogger } from "../lib/logger.js";
import { ADMISSION, admitAdministrator } from "./sessionStateGuard.js";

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

  // 1) Customer token (owner self-service). A signature/issuer/audience mismatch
  //    throws — that just means "not a customer token", so fall through to admin.
  try {
    const payload = verifyCustomerToken(token);
    const customerUser: CustomerRequestUser = {
      id: payload.sub,
      accountId: payload.accountId,
      roleId: payload.roleId,
      roleName: payload.roleName,
      permissions: payload.permissions,
    };
    request.customerUser = customerUser;
    // Bind tenant context so downstream tenant-guarded queries run scoped to
    // this account — same as requireClientAuth.
    enterTenantContext({ accountId: payload.accountId });
    return;
  } catch {
    // Not a customer token — try the admin path.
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
    if (admission.outcome === ADMISSION.UNANSWERED) {
      await sendProblem(request, reply, admission.error, request.log);
      return;
    }
    code = admission.code;
  }

  authLogger.warn({ code }, "customer-or-admin authentication failed for both token kinds");
  await reply.code(401).send({
    ok: false,
    error: { code, message: "Invalid or expired token" },
  });
}
