/**
 * @file rbacMiddleware.ts
 * @description Fastify middleware for role-based access control, resolving RbacService
 *              from DI and enforcing permission checks on protected routes.
 * @layer infrastructure
 */
import { FastifyRequest, FastifyReply } from "fastify";
import type { RbacService } from "./rbacService.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { TOKENS } from "../infrastructure/container/types.js";

/**
 * Resolve RbacService from the DI container attached to the Fastify instance.
 */
function resolveRbacService(request: FastifyRequest): RbacService | null {
  const server = request.server as unknown as {
    container?: { resolve: (token: symbol) => unknown };
  };
  return (server.container?.resolve(TOKENS.RbacService) as RbacService) ?? null;
}

/**
 * Reads the caller from the request: `request.auth.user`, which the administrator authentication
 * writes, or else `request.user`, which the integration key middleware writes. A customer's
 * authentication writes `request.customerUser`, which this function does not read.
 */
function resolveUser(request: FastifyRequest) {
  return request.auth?.user ?? request.user ?? null;
}

/**
 * @description Builds a pre-handler that lets the request through when the caller's role holds
 *   at least one of the named permissions. It answers 401 when no caller is authenticated, 500
 *   when the RBAC service cannot be resolved, and 403 `PERMISSION_DENIED` when the role holds
 *   none of them.
 * @param permissions - The permissions, any one of which grants access
 * @returns The pre-handler
 */
export function requirePermission(...permissions: Permission[]) {
  return async function permissionMiddleware(request: FastifyRequest, reply: FastifyReply) {
    const user = resolveUser(request);
    if (!user) {
      return reply.code(401).send({
        error: "Authentication required",
        requiredPermissions: permissions,
      });
    }

    const rbacSvc = resolveRbacService(request);
    if (!rbacSvc) {
      return reply.code(500).send({ error: "RBAC service unavailable" });
    }

    const userRole = user.role;
    const hasPermission = await rbacSvc.hasAnyPermission(userRole, permissions);

    if (!hasPermission) {
      return reply.code(403).send({
        ok: false,
        error: {
          code: "PERMISSION_DENIED",
          message: `Required permissions: ${permissions.join(", ")}`,
        },
      });
    }
  };
}
