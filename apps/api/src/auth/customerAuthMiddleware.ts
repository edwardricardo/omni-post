/**
 * @file customerAuthMiddleware.ts
 * @description Fastify preHandler middleware that authenticates customer users.
 *   Validates Bearer tokens issued by the customer JWT system, rejects admin tokens
 *   (type !== 'customer') and checks that the session a token names is live.
 * @layer infrastructure
 */

import type { FastifyRequest, FastifyReply } from "fastify";
import { verifyCustomerToken, type CustomerJwtPayload } from "./customerJwt.js";
import { ADMISSION, admitMember } from "./sessionStateGuard.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { authLogger } from "../lib/logger.js";

/**
 * Shape attached to request.customerUser when authentication succeeds.
 */
export interface CustomerRequestUser {
  id: string;
  accountId: string;
  roleId: string;
  roleName: string;
  /** Permission strings granted by the role at sign time (snapshot from JWT). */
  permissions: readonly string[];
}

/**
 * Extend Fastify request to include the customerUser property.
 */
declare module "fastify" {
  interface FastifyRequest {
    customerUser?: CustomerRequestUser;
  }
}

/** The one answer to a token that is refused, whatever refused it. */
const REFUSED_TOKEN = { error: "Invalid or expired token" } as const;

/** The claims of a Member's access token, or null when it does not verify. */
function verifiedClaimsOf(token: string): CustomerJwtPayload | null {
  try {
    return verifyCustomerToken(token);
  } catch (error: unknown) {
    authLogger.warn({ err: error }, "Customer authentication failed");
    return null;
  }
}

/**
 * @function requireClientAuth
 * @description Fastify preHandler that requires a Member's access token whose session is live: it
 *   verifies the Bearer token, reads the state of its session and only then sets the request's
 *   principal. The handler runs inside the tenant context of the token's Organization. A token
 *   that does not verify, a closed session, a Member that is gone or inactive and a changed role
 *   get one and the same 401; a store that does not answer, 503.
 * @param request - The incoming request, whose `Authorization` header carries the bearer token
 * @param reply - The reply, used to answer when the request is refused
 */
export async function requireClientAuth(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const authHeader = request.headers.authorization;
  const token = authHeader?.startsWith("Bearer ") ? authHeader.substring(7) : "";
  if (!token) {
    return reply.code(401).send({ error: "Authorization token required" });
  }

  const payload = verifiedClaimsOf(token);
  if (payload === null) {
    return reply.code(401).send(REFUSED_TOKEN);
  }

  const admission = await admitMember(request, payload);
  if (admission.outcome === ADMISSION.UNANSWERED) {
    await sendProblem(request, reply, admission.error, request.log);
    return;
  }
  if (admission.outcome === ADMISSION.REFUSED) {
    authLogger.warn({ state: admission.state }, "Customer session refused");
    return reply.code(401).send(REFUSED_TOKEN);
  }
}
