/**
 * @file rbacClient.ts
 * @description Role-Based Access Control endpoints — list/manage roles,
 *              set a role's permissions, change user roles, and read the
 *              hierarchy and aggregated security stats.
 * @layer infrastructure
 */

import type {
  CreateRoleInput,
  RbacHierarchy,
  RoleInfo,
  SecurityStats,
  UpdateRoleInput,
} from "../types";
import { http } from "./http";

/**
 * @constant rbacClient
 * @description Methods for `/admin/rbac/*`.
 */
export const rbacClient = {
  getRoles: () =>
    http<{ ok: boolean; roles: RoleInfo[]; permissionCategories: Record<string, string[]> }>(
      "/admin/rbac/roles"
    ),

  getUsersByRole: (role: string) =>
    http<{ ok: boolean; users: unknown[]; count: number }>(`/admin/rbac/roles/${role}/users`),

  updateUserRole: (userId: string, role: string, reason: string) =>
    http<{ ok: boolean }>(`/admin/rbac/users/${userId}/role`, {
      method: "PUT",
      body: JSON.stringify({ role, reason }),
    }),

  createRole: (data: CreateRoleInput) =>
    http<{ ok: boolean; role: unknown }>("/admin/rbac/roles", {
      method: "POST",
      body: JSON.stringify(data),
    }),

  updateRole: (roleId: string, data: UpdateRoleInput) =>
    http<{ ok: boolean }>(`/admin/rbac/roles/${roleId}`, {
      method: "PUT",
      body: JSON.stringify(data),
    }),

  setRolePermissions: (roleId: string, permissions: string[]) =>
    http<{ ok: boolean }>(`/admin/rbac/roles/${roleId}/permissions`, {
      method: "PUT",
      body: JSON.stringify({ permissions }),
    }),

  deleteRole: (roleId: string) =>
    http<{ ok: boolean }>(`/admin/rbac/roles/${roleId}`, {
      method: "DELETE",
    }),

  getHierarchy: () => http<{ ok: boolean } & RbacHierarchy>("/admin/rbac/hierarchy"),

  getStatus: () => http<{ ok: boolean } & SecurityStats>("/admin/rbac/status"),
};
