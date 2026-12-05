/**
 * @file dashboardQuickActions.test.tsx
 * @description Pins the admin dashboard's quick actions: the four it shows, in order, each named
 *   by its catalog label and leading to its page, the one titled "System Logs" to the audit-log
 *   page its title describes. The dashboard statistics hook, the chart colours, the charts, the
 *   setup banner and next-intl's navigation are stand-ins.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { AnchorHTMLAttributes } from "react";
import enMessages from "@/messages/en.json";
import Dashboard from "@/app/[locale]/(dashboard)/page";
import type { DashboardStats } from "@/lib/api/types";

const stats = vi.hoisted(() => ({ refetch: vi.fn() }));

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/hooks/api/useDashboardStats", () => ({
  useDashboardStats: () => ({
    data: makeStats(),
    isLoading: false,
    error: null,
    refetch: stats.refetch,
  }),
}));

vi.mock("@/hooks/useChartColors", () => ({
  useChartColors: () => ({
    accent: "#000000",
    success: "#000000",
    error: "#000000",
    warning: "#000000",
    textPrimary: "#000000",
    textSecondary: "#000000",
    textTertiary: "#000000",
    bgElevated: "#000000",
    borderSubtle: "#000000",
    subscriptionColors: {},
  }),
}));

vi.mock("@/components/charts", () => ({
  DonutChart: () => null,
  HorizontalBarChart: () => null,
}));

vi.mock("@/components/dashboard/SetupBanner", () => ({ SetupBanner: () => null }));

function makeStats(overrides: Partial<DashboardStats> = {}): DashboardStats {
  return {
    accounts: { total: 12, active: 10, trialsActive: 2, trialsExpiring: 1 },
    activity: { loginsToday: 4, newAccountsToday: 1 },
    projects: 7,
    lastUpdated: "2026-12-04T12:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  stats.refetch.mockReset();
});

describe("dashboard quick actions", () => {
  it("leads the System Logs quick action to the audit-log page and none to the outbox page", () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <Dashboard />
      </NextIntlClientProvider>
    );

    const quick = enMessages.pages.dashboard.quickActions;
    const quickActions = screen.getByRole("navigation", { name: quick.title });
    expect(
      within(quickActions)
        .getAllByRole("link")
        .map((link) => [link.getAttribute("aria-label"), link.getAttribute("href")])
    ).toEqual([
      [quick.manageAccounts, "/accounts"],
      [quick.subscriptions, "/subscriptions"],
      [quick.analytics, "/analytics"],
      [quick.systemLogs, "/logs"],
    ]);
  });
});
