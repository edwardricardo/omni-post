/**
 * @file SchedulingPageTabFromUrl.test.tsx
 * @description Integration tests for the tab the scheduling page opens: the tab a link names in
 *              the URL, the calendar when the URL names none or one the page does not have (and
 *              the unknown name is never rendered), and the tab bar still switching tabs after
 *              that. Each tab's view is stubbed, so the assertions stay on the page's own tablist
 *              and panels; the page's two queries are served by MSW.
 *
 *              Canon: `msw-v2-setup-for-vitest-tests-with-tanstack-query`.
 * @layer infrastructure
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import SchedulingPage from "../../app/[locale]/dashboard/scheduling/page";
import type { OptimalTime } from "@/types/multi-platform-scheduling";
import { server } from "../mocks/server";
import { renderInLocale, TEST_CATALOGS } from "../intl-test-utils";

let mockSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
}));

// The recurring-posts shortcut uses the locale-aware Link, which needs next-intl's routing
// context; a plain anchor stands in for it.
vi.mock("@/i18n/navigation", () => ({
  Link: ({
    children,
    href,
    ...rest
  }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("@/providers/ProjectProvider", () => ({
  useProject: () => ({ projectId: "project-1", accountId: "account-1" }),
}));

// Each view fetches and renders on its own; stubbing them keeps these tests on the page's tabs.
vi.mock("@/components/scheduling", () => ({ SchedulingDashboard: () => null }));
vi.mock("@/components/scheduling/MultiPlatformScheduler", () => ({
  MultiPlatformScheduler: () => null,
}));
vi.mock("@/components/scheduling/views/BulkScheduleView", () => ({ BulkScheduleView: () => null }));
vi.mock("@/components/scheduling/views/OptimalTimesView", () => ({
  OptimalTimesView: () => null,
}));
vi.mock("@/components/scheduling/views/RulesView", () => ({ RulesView: () => null }));

const PROXY = "/api/backend";
const tabLabels = TEST_CATALOGS.es.scheduling.tabs;

// A name every object inherits, so a tab lookup by object key would wrongly accept it.
const UNKNOWN_TAB = "constructor";

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function makeOptimalTime(overrides: Partial<OptimalTime> = {}): OptimalTime {
  return {
    dayOfWeek: 2,
    hour: 9,
    avgEngagement: 4.2,
    sampleSize: 12,
    confidence: 0.8,
    ...overrides,
  };
}

function makeClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 0, refetchOnWindowFocus: false },
    },
  });
}

async function openPageAt(search: string) {
  mockSearchParams = new URLSearchParams(search);
  const client = makeClient();
  const view = renderInLocale(
    "es",
    <QueryClientProvider client={client}>
      <SchedulingPage />
    </QueryClientProvider>
  );
  // The page's two queries settle before any assertion, so no request outlives its test.
  await waitFor(() => expect(client.isFetching()).toBe(0));
  return view;
}

function selectedTabs(): Array<string | null> {
  return screen
    .getAllByRole("tab")
    .filter((tab) => tab.getAttribute("aria-selected") === "true")
    .map((tab) => tab.textContent);
}

function openPanels(): Array<string | null> {
  return screen.getAllByRole("tabpanel").map((panel) => panel.getAttribute("aria-label"));
}

beforeEach(() => {
  mockSearchParams = new URLSearchParams();
  server.use(
    http.get(`${PROXY}/analytics/optimal-times`, () =>
      HttpResponse.json({ ok: true, data: { optimalTimes: [makeOptimalTime()] } })
    ),
    http.get(`${PROXY}/scheduling/rules`, () =>
      HttpResponse.json({ ok: true, data: { rules: [] } })
    )
  );
});

describe("SchedulingPage — the tab the URL names", () => {
  it("opens the optimal-times tab when the URL names it", async () => {
    await openPageAt("tab=optimal");

    expect(selectedTabs()).toEqual([tabLabels.optimal]);
    expect(openPanels()).toEqual([tabLabels.optimal]);
  });

  it("opens the calendar tab when the URL names no tab", async () => {
    await openPageAt("");

    expect(selectedTabs()).toEqual([tabLabels.calendar]);
    expect(openPanels()).toEqual([tabLabels.calendar]);
  });

  it("opens the calendar tab and renders nothing of the value when the URL names an unknown tab", async () => {
    const { container } = await openPageAt(`tab=${UNKNOWN_TAB}`);

    expect(selectedTabs()).toEqual([tabLabels.calendar]);
    expect(openPanels()).toEqual([tabLabels.calendar]);
    expect(container.innerHTML.includes(UNKNOWN_TAB)).toBe(false);
  });

  it.each([
    ["an inherited object key", "tab=__proto__"],
    ["an inherited method name", "tab=toString"],
    ["a tab id in another case", "tab=OPTIMAL"],
    ["a tab id followed by a null byte", "tab=optimal%00"],
    ["an empty value", "tab="],
    ["an unknown value ahead of a tab id", "tab=nope&tab=optimal"],
  ])("opens the calendar tab when the URL names %s", async (_case, search) => {
    await openPageAt(search);

    expect(selectedTabs()).toEqual([tabLabels.calendar]);
    expect(openPanels()).toEqual([tabLabels.calendar]);
  });

  it.each([
    ["percent-encoded", "tab=%6Fptimal"],
    ["ahead of a second value", "tab=optimal&tab=rules"],
  ])("opens the optimal-times tab when the URL names it %s", async (_case, search) => {
    await openPageAt(search);

    expect(selectedTabs()).toEqual([tabLabels.optimal]);
    expect(openPanels()).toEqual([tabLabels.optimal]);
  });

  it("switches to the tab the user picks after opening the one the URL names", async () => {
    await openPageAt("tab=optimal");

    fireEvent.click(screen.getByRole("tab", { name: tabLabels.rules }));

    expect(selectedTabs()).toEqual([tabLabels.rules]);
    expect(openPanels()).toEqual([tabLabels.rules]);
  });
});
