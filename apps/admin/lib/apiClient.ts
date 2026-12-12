/**
 * @file apiClient.ts
 * @description Facade for the admin app's API surface. Composes per-domain
 *              clients (Dashboard, Audit, MFA, RBAC, Secrets, Channels,
 *              OIDC, Providers) into the single
 *              `api` object used across the admin app, exposing them under a
 *              nested shape (`api.admin.X`, `api.audit.X`,
 *              `api.security.mfa.X`, `api.security.rbac.X`). Types are
 *              re-exported for consumers that import them from
 *              `@/lib/apiClient`.
 * @layer infrastructure
 */

import { auditClient } from "./api/clients/auditClient";
import { dashboardClient } from "./api/clients/dashboardClient";
import { mfaClient } from "./api/clients/mfaClient";
import { rbacClient } from "./api/clients/rbacClient";
import { secretsClient } from "./api/clients/secretsClient";
import { channelsAdminClient } from "./api/clients/channelsAdminClient";
import { oidcAdminClient } from "./api/clients/oidcAdminClient";
import { providersAdminClient } from "./api/clients/providersAdminClient";

// Re-export types so consumers can import them from "@/lib/apiClient".
export type {
  AccountSummary,
  AuditLog,
  AuditLogFilters,
  DashboardStats,
  RbacHierarchy,
  RoleInfo,
  SecurityStats,
} from "./api/types";

/**
 * @constant api
 * @description Flat facade with a nested per-domain shape. Each property is
 *              backed by a per-domain client; this object only re-exposes
 *              their methods.
 */
export const api = {
  // Admin Dashboard
  admin: {
    getDashboardStats: dashboardClient.getDashboardStats,
    getAccountSummary: dashboardClient.getAccountSummary,
    getAccounts: dashboardClient.getAccounts,
    getSubscriptionSummary: dashboardClient.getSubscriptionSummary,
  },

  // Audit
  audit: {
    getLogs: auditClient.getLogs,
    getStats: auditClient.getStats,
  },

  // Security — MFA + RBAC
  security: {
    mfa: {
      getStatus: mfaClient.getStatus,
      setup: mfaClient.setup,
      verifySetup: mfaClient.verifySetup,
      disable: mfaClient.disable,
      regenerateBackupCodes: mfaClient.regenerateBackupCodes,
      getUserStatus: mfaClient.getUserStatus,
      forceDisable: mfaClient.forceDisable,
    },
    rbac: {
      getRoles: rbacClient.getRoles,
      getUsersByRole: rbacClient.getUsersByRole,
      updateUserRole: rbacClient.updateUserRole,
      createRole: rbacClient.createRole,
      updateRole: rbacClient.updateRole,
      setRolePermissions: rbacClient.setRolePermissions,
      deleteRole: rbacClient.deleteRole,
      getHierarchy: rbacClient.getHierarchy,
      getStatus: rbacClient.getStatus,
    },
    secrets: {
      getRotationStatus: secretsClient.getRotationStatus,
    },
    channels: {
      forceReauth: channelsAdminClient.forceReauth,
    },
    oidc: {
      replaceClientSecret: oidcAdminClient.replaceClientSecret,
    },
    providers: {
      forceMassReauth: providersAdminClient.forceMassReauth,
    },
  },
};
