/**
 * @file rbacService.ts
 * @description Role-based access control service. A role's permissions are read
 *              from the Role / RolePermission tables through the role repository,
 *              so an administrator changes them without a deploy. SUPER_ADMIN
 *              always receives every permission, whatever the tables hold.
 * @layer infrastructure
 */

import { ok, err, type Result } from "@shared/types";
import type { CachePort } from "@ports/core";
import { emitAudit } from "../services/audit.js";
import type { AdminUserRepositoryPort } from "@core/domain/repositories/AdminUserRepository.js";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import type { RoleRepository } from "@core/domain/repositories/RoleRepository.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { authLogger } from "../lib/logger.js";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface RoleInfo {
  id: string;
  role: string;
  permissions: Permission[];
  description: string;
  level: number;
  isSystem: boolean;
  userCount: number;
}

export interface UserPermissions {
  userId: string;
  role: string;
  permissions: Permission[];
  canAccess: (permission: Permission) => boolean;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class RbacService {
  private cache: CachePort | undefined;
  private static readonly CACHE_TTL_SECONDS = 60;
  private static readonly CACHE_KEY_PREFIX = "rbac:role:";
  private static readonly CACHE_TAG = "rbac:role";

  constructor(
    private readonly userRepo: AdminUserRepositoryPort,
    private readonly roleRepo: RoleRepository,
    private readonly auditLog: AuditLogRepository,
    cache?: CachePort
  ) {
    this.cache = cache;
  }

  // -------------------------------------------------------------------------
  // Permission cache
  // -------------------------------------------------------------------------

  /**
   * Load permissions for a role from the DB (or cache).
   * SUPER_ADMIN always gets every permission regardless of DB contents.
   *
   * The cache is the `CachePort` every pod shares, so once `invalidateCache()`
   * drops a role's entry, no pod grants a revoked permission from its cache.
   * All entries share the `rbac:role` tag so `invalidateCache()` (no arg)
   * wipes the whole pool without enumerating role names.
   */
  private async loadRolePermissions(roleName: string): Promise<Permission[]> {
    if (roleName === "SUPER_ADMIN") return Object.values(Permission);

    const cacheKey = `${RbacService.CACHE_KEY_PREFIX}${roleName}`;
    const factory = async (): Promise<Permission[]> => {
      const permissionNames = await this.roleRepo.findPermissionNamesByName(roleName);
      return permissionNames
        .filter((p) => Object.values(Permission).includes(p as Permission))
        .map((p) => p as Permission);
    };

    if (!this.cache) return factory();
    return this.cache.getOrSet<Permission[]>(cacheKey, factory, {
      ttlSeconds: RbacService.CACHE_TTL_SECONDS,
      tags: [RbacService.CACHE_TAG],
    });
  }

  /**
   * @method invalidateCache
   * @description Drops the cached permissions of one role, or of every role when no name is
   *              given. The cache is shared, so the drop reaches every pod.
   * @param roleName - The role whose entry is dropped; absent drops every role's entry
   */
  async invalidateCache(roleName?: string): Promise<void> {
    if (!this.cache) return;
    if (roleName) {
      await this.cache.delete(`${RbacService.CACHE_KEY_PREFIX}${roleName}`);
    } else {
      await this.cache.invalidateByTag(RbacService.CACHE_TAG);
    }
  }

  // -------------------------------------------------------------------------
  // Permission checks (async — hit cache / DB)
  // -------------------------------------------------------------------------

  /**
   * @method hasPermission
   * @description Tells whether a role holds one permission. SUPER_ADMIN holds every one.
   * @param userRole - The role's name
   * @param permission - The permission asked for
   * @returns True when the role holds the permission
   */
  async hasPermission(userRole: string, permission: Permission): Promise<boolean> {
    if (userRole === "SUPER_ADMIN") return true;
    const perms = await this.loadRolePermissions(userRole);
    return perms.includes(permission);
  }

  /**
   * @method hasAnyPermission
   * @description Tells whether a role holds at least one of the permissions. SUPER_ADMIN holds
   *              every one.
   * @param userRole - The role's name
   * @param permissions - The permissions, any of which suffices
   * @returns True when the role holds one of them
   */
  async hasAnyPermission(userRole: string, permissions: Permission[]): Promise<boolean> {
    if (userRole === "SUPER_ADMIN") return true;
    const perms = await this.loadRolePermissions(userRole);
    return permissions.some((p) => perms.includes(p));
  }

  /**
   * @method hasAllPermissions
   * @description Tells whether a role holds every one of the permissions. SUPER_ADMIN holds
   *              every one.
   * @param userRole - The role's name
   * @param permissions - The permissions, all of which are needed
   * @returns True when the role holds all of them
   */
  async hasAllPermissions(userRole: string, permissions: Permission[]): Promise<boolean> {
    if (userRole === "SUPER_ADMIN") return true;
    const perms = await this.loadRolePermissions(userRole);
    return permissions.every((p) => perms.includes(p));
  }

  /**
   * @method getUserPermissions
   * @description Returns the permissions a user holds through their role, with a check bound
   *              to them.
   * @param userId - The user's id, echoed in the result
   * @param userRole - The user's role name
   * @returns The user's id, role, permissions and a `canAccess` check over them
   */
  async getUserPermissions(userId: string, userRole: string): Promise<UserPermissions> {
    const permissions = await this.loadRolePermissions(userRole);

    return {
      userId,
      role: userRole,
      permissions,
      canAccess: (permission: Permission) => permissions.includes(permission),
    };
  }

  // -------------------------------------------------------------------------
  // Role queries (DB-backed)
  // -------------------------------------------------------------------------

  /**
   * @method getRoleInfo
   * @description Reads one role with its permissions and the number of users who hold it. A
   *              stored permission outside the catalog is left out; SUPER_ADMIN lists every one.
   * @param roleName - The role's name
   * @returns The role's information, ROLE_NOT_FOUND, or DATABASE_ERROR when the read fails
   */
  async getRoleInfo(
    roleName: string
  ): Promise<Result<RoleInfo, "ROLE_NOT_FOUND" | "DATABASE_ERROR">> {
    try {
      const role = await this.roleRepo.findInfoByName(roleName);

      if (!role) return err("ROLE_NOT_FOUND");

      return ok({
        id: role.id,
        role: role.name,
        description: role.description,
        level: role.level,
        isSystem: role.isSystem,
        permissions:
          role.name === "SUPER_ADMIN"
            ? Object.values(Permission)
            : role.permissions
                .filter((p) => Object.values(Permission).includes(p as Permission))
                .map((p) => p as Permission),
        userCount: role.userCount,
      });
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Get role info error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method getAllRoles
   * @description Reads every active role with its permissions and user count, leaving out a
   *              stored permission outside the catalog; SUPER_ADMIN lists every one.
   * @returns The roles' information, or DATABASE_ERROR when the read fails
   */
  async getAllRoles(): Promise<Result<RoleInfo[], "DATABASE_ERROR">> {
    try {
      const roles = await this.roleRepo.findAllActiveInfo();

      return ok(
        roles.map((r) => ({
          id: r.id,
          role: r.name,
          description: r.description,
          level: r.level,
          isSystem: r.isSystem,
          permissions:
            r.name === "SUPER_ADMIN"
              ? Object.values(Permission)
              : r.permissions
                  .filter((p) => Object.values(Permission).includes(p as Permission))
                  .map((p) => p as Permission),
          userCount: r.userCount,
        }))
      );
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Get all roles error");
      return err("DATABASE_ERROR");
    }
  }

  // -------------------------------------------------------------------------
  // Role mutations
  // -------------------------------------------------------------------------

  /**
   * @method updateUserRole
   * @description Moves a user to another role on behalf of a SUPER_ADMIN, who cannot move
   *              themselves, and records the change in the audit log.
   * @param adminUserId - The administrator making the change
   * @param targetUserId - The user whose role changes
   * @param newRoleName - The role the user moves to
   * @param reason - Why, as recorded in the audit log
   * @returns Ok, or the reason the change was refused or failed
   */
  async updateUserRole(
    adminUserId: string,
    targetUserId: string,
    newRoleName: string,
    reason: string
  ): Promise<
    Result<
      void,
      | "USER_NOT_FOUND"
      | "INVALID_ROLE"
      | "INSUFFICIENT_PERMISSIONS"
      | "CANNOT_MODIFY_SELF"
      | "DATABASE_ERROR"
    >
  > {
    try {
      // Validate role exists
      const role = await this.roleRepo.findByName(newRoleName);
      if (!role) return err("INVALID_ROLE");

      // Prevent self-modification
      if (adminUserId === targetUserId) return err("CANNOT_MODIFY_SELF");

      // Get admin user to check permissions
      const adminUserResult = await this.userRepo.findById(adminUserId);
      if (!adminUserResult.ok) return err("USER_NOT_FOUND");

      const adminUser = adminUserResult.value;

      // Only SUPER_ADMIN can modify roles
      if (adminUser.role !== "SUPER_ADMIN") return err("INSUFFICIENT_PERMISSIONS");

      // Get target user
      const targetUserResult = await this.userRepo.findById(targetUserId);
      if (!targetUserResult.ok) return err("USER_NOT_FOUND");

      const targetUser = targetUserResult.value;
      const oldRole = targetUser.role;

      // Update user role
      await this.userRepo.update(targetUserId, { roleId: role.id });

      // Log the role change
      await emitAudit(this.auditLog, {
        action: "USER_ROLE_UPDATED",
        category: "SECURITY",
        severity: "CRITICAL",
        userId: adminUserId,
        accountId: adminUser.id,
        resourceType: "AdminUser",
        resourceId: targetUserId,
        details: {
          targetUserId,
          oldRole,
          newRole: newRoleName,
          reason,
          targetUserEmail: targetUser.email,
        },
      });

      return ok(undefined);
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Update user role error");
      return err("DATABASE_ERROR");
    }
  }

  /**
   * @method getUsersByRole
   * @description Lists the users who hold a role.
   * @param roleName - The role's name
   * @returns The users, INVALID_ROLE when no role has the name, or DATABASE_ERROR when the read
   *          fails
   */
  async getUsersByRole(roleName: string): Promise<
    Result<
      Array<{
        id: string;
        email: string;
        name: string;
        role: string;
        isActive: boolean;
        lastLoginAt: Date | null;
        createdAt: Date;
      }>,
      "INVALID_ROLE" | "DATABASE_ERROR"
    >
  > {
    try {
      const role = await this.roleRepo.findByName(roleName);
      if (!role) return err("INVALID_ROLE");

      const users = await this.userRepo.findByRoleId(role.id);

      return ok(
        users.map((u) => ({
          id: u.id,
          email: u.email,
          name: u.name,
          role: u.role,
          isActive: u.isActive,
          lastLoginAt: u.lastLoginAt,
          createdAt: u.createdAt,
        }))
      );
    } catch (error: unknown) {
      authLogger.error({ err: error }, "Get users by role error");
      return err("DATABASE_ERROR");
    }
  }

  // -------------------------------------------------------------------------
  // Utilities
  // -------------------------------------------------------------------------

  /**
   * @method getPermissionCategories
   * @description Groups the catalog's permissions into the categories the roles screen shows.
   * @returns Each category's label with its permissions
   */
  getPermissionCategories(): Record<string, Permission[]> {
    return {
      "User Management": [
        Permission.USER_READ,
        Permission.USER_MANAGE,
        Permission.USER_MANAGE_ROLES,
      ],
      "Account Management": [Permission.ACCOUNT_READ, Permission.ACCOUNT_MANAGE],
      "Billing & Subscriptions": [Permission.BILLING_READ, Permission.BILLING_MANAGE],
      Pricing: [Permission.PRICING_MANAGE],
      Analytics: [Permission.ANALYTICS_READ, Permission.ANALYTICS_EXPORT],
      "System Administration": [Permission.SYSTEM_CONFIGURE, Permission.SYSTEM_MONITOR],
      "Audit & Compliance": [Permission.AUDIT_READ, Permission.AUDIT_EXPORT],
      Dashboard: [Permission.DASHBOARD_VIEW],
      Posts: [Permission.POST_MANAGE],
      Secrets: [Permission.SECRETS_VIEW],
      "Channel Admin": [Permission.CHANNELS_FORCE_REAUTH],
      "OIDC Admin": [Permission.OIDC_REPLACE_SECRET],
      "API Keys Admin": [Permission.APIKEYS_ADMIN_ROTATE],
      "Provider Admin (Mass)": [Permission.PROVIDERS_MASS_FORCE_REAUTH],
    };
  }

  /**
   * @method canModifyRole
   * @description Guards the role hierarchy against privilege escalation: an administrator may
   *              change a role only when their own role's stored level is at least the target's.
   *              An unknown role counts as level 0.
   * @param adminRole - The acting administrator's role name
   * @param targetRole - The role to be changed
   * @returns True when the administrator's level reaches the target's
   */
  async canModifyRole(adminRole: string, targetRole: string): Promise<boolean> {
    const [adminRoleRecord, targetRoleRecord] = await Promise.all([
      this.roleRepo.findByName(adminRole),
      this.roleRepo.findByName(targetRole),
    ]);

    const adminLevel = adminRoleRecord?.level ?? 0;
    const targetLevel = targetRoleRecord?.level ?? 0;

    return adminLevel >= targetLevel;
  }
}
