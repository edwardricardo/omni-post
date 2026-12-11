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
import { authLogger } from "../lib/logger.js";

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

/**
 * @description Builds a pre-handler that lets the request through only when the caller's role
 *   holds every named permission. It answers 401 when no caller is authenticated, 500 when the
 *   RBAC service cannot be resolved, and 403 `PERMISSION_DENIED` naming the permissions the role
 *   lacks.
 * @param permissions - The permissions the role must all hold
 * @returns The pre-handler
 */
export function requireAllPermissions(...permissions: Permission[]) {
  return async function allPermissionsMiddleware(request: FastifyRequest, reply: FastifyReply) {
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
    const hasAllPerms = await rbacSvc.hasAllPermissions(userRole, permissions);

    if (!hasAllPerms) {
      const userPermissions = await rbacSvc.getUserPermissions(user.id, userRole);
      const missingPermissions = permissions.filter(
        (p) => !userPermissions.permissions.includes(p)
      );

      return reply.code(403).send({
        ok: false,
        error: {
          code: "PERMISSION_DENIED",
          message: `Missing permissions: ${missingPermissions.join(", ")}`,
        },
      });
    }
  };
}

/**
 * @description Builds a pre-handler that lets the request through when the caller owns the
 *   resource or, failing that, when the caller's role holds the fallback permission. It answers
 *   401 when no caller is authenticated, 403 `PERMISSION_DENIED` when neither holds, and 500
 *   when the RBAC service cannot be resolved or the owner cannot be read.
 * @param getResourceOwnerId - Reads the id of the resource's owner from the request
 * @param fallbackPermission - The permission that grants access to a caller who is not the owner
 * @returns The pre-handler
 */
export function requireOwnershipOrPermission(
  getResourceOwnerId: (request: FastifyRequest) => string | Promise<string>,
  fallbackPermission: Permission
) {
  return async function ownershipMiddleware(request: FastifyRequest, reply: FastifyReply) {
    const user = resolveUser(request);
    if (!user) {
      return reply.code(401).send({
        error: "Authentication required",
      });
    }

    try {
      const resourceOwnerId = await getResourceOwnerId(request);
      const isOwner = user.id === resourceOwnerId;

      if (isOwner) {
        return; // Owner has access
      }

      // Not owner, check permission
      const rbacSvc = resolveRbacService(request);
      if (!rbacSvc) {
        return reply.code(500).send({ error: "RBAC service unavailable" });
      }

      const hasPerm = await rbacSvc.hasPermission(user.role, fallbackPermission);

      if (!hasPerm) {
        return reply.code(403).send({
          ok: false,
          error: {
            code: "PERMISSION_DENIED",
            message: `Required permission: ${fallbackPermission}`,
          },
        });
      }
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Ownership middleware error");
      return reply.code(500).send({ error: "Failed to verify resource ownership" });
    }
  };
}
