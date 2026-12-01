/**
 * @file routeContext.ts
 * @description The context a route handler's method receives: the request, its reply and, on an
 *   authenticated request, the user and the tenant it acts for.
 * @layer infrastructure
 */
import type { FastifyRequest, FastifyReply } from "fastify";

/** What a route handler's method receives. */
export interface RouteContext {
  request: FastifyRequest;
  reply: FastifyReply;
  userId?: string;
  tenantId?: string;
}
