/**
 * @file dashboardClient.ts
 * @description Admin dashboard, accounts, and subscriptions endpoints.
 *              Powers the admin home page, the administrators' list of the
 *              MFA page, and the subscriptions overview.
 * @layer infrastructure
 */

import type {
  AccountListFilters,
  AccountListResponse,
  AccountSummary,
  DashboardStats,
  SubscriptionSummary,
} from "../types";
import { http } from "./http";

/**
 * @constant dashboardClient
 * @description Methods for `/admin/dashboard/*`, `/admin/accounts/*` and
 *              `/admin/subscriptions/*`.
 */
export const dashboardClient = {
  getDashboardStats: () =>
    http<{ ok: boolean; stats: DashboardStats; timestamp: string }>("/admin/dashboard/stats"),

  getAccountSummary: () =>
    http<{ ok: boolean; accounts: AccountSummary[]; total: number; timestamp: string }>(
      "/admin/accounts/summary"
    ),

  getAccounts: (filters?: AccountListFilters) => {
    const p = new URLSearchParams();
    if (filters) {
      for (const [k, v] of Object.entries(filters)) {
        if (v != null) p.set(k, String(v));
      }
    }
    const qs = p.toString();
    return http<AccountListResponse>(`/admin/accounts${qs ? `?${qs}` : ""}`);
  },

  getSubscriptionSummary: () =>
    http<{ ok: boolean } & SubscriptionSummary & { timestamp: string }>(
      "/admin/subscriptions/summary"
    ),
};
