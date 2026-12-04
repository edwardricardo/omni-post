/**
 * @file PredictiveAnalyticsBestTimesLink.test.tsx
 * @description Integration tests for the AI analytics dashboard's tabs and its way to the best
 *              times to post: the dashboard offers no performance tab, opens on its ROI forecast,
 *              and links to the scheduling page with its optimal-times tab named. The three
 *              predictive-analytics endpoints are served by MSW as the backend answers them,
 *              the audience prediction with 501.
 *
 *              Canon: `msw-v2-setup-for-vitest-tests-with-tanstack-query`.
 * @layer infrastructure
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import PredictiveAnalytics from "@/components/ai/PredictiveAnalytics";
import type {
  CrossPlatformApiValue,
  ROIApiValue,
} from "@/components/ai/analytics/hooks/usePredictiveData/apiTypes";
import { server } from "../mocks/server";
import { renderInLocale, TEST_CATALOGS } from "../intl-test-utils";

// The locale-aware Link needs next-intl's routing context; a plain anchor keeps the href the
// component passes, which is what the link test reads.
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

const PROXY = "/api/backend";
const messages = TEST_CATALOGS.es.ai.components;

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function makeRoi(overrides: Partial<ROIApiValue> = {}): ROIApiValue {
  return {
    totalInvestment: 200,
    totalRevenue: 500,
    roi: 1.5,
    roiPercentage: 150,
    ...overrides,
  };
}

function makeCrossPlatform(overrides: Partial<CrossPlatformApiValue> = {}): CrossPlatformApiValue {
  return {
    summary: { totalPosts: 12, totalEngagements: 240, avgEngagementRate: 4, totalReach: 12000 },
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

function renderDashboard() {
  return renderInLocale(
    "es",
    <QueryClientProvider client={makeClient()}>
      <PredictiveAnalytics />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  server.use(
    http.get(`${PROXY}/analytics/roi`, () => HttpResponse.json({ ok: true, data: makeRoi() })),
    http.get(`${PROXY}/analytics/cross-platform`, () =>
      HttpResponse.json({ ok: true, data: makeCrossPlatform() })
    ),
    http.post(`${PROXY}/ai/predict-audience`, () =>
      HttpResponse.json({ ok: false, error: "NOT_IMPLEMENTED" }, { status: 501 })
    )
  );
});

describe("PredictiveAnalytics — tabs and the link to the best times", () => {
  it("offers the ROI, audience and competitive tabs and no performance tab once loaded", async () => {
    renderDashboard();

    const tabBar = await screen.findByRole("navigation");
    const tabNames = within(tabBar)
      .getAllByRole("button")
      .map((tab) => tab.textContent);
    expect(tabNames).toEqual([
      messages.tabNav.roi,
      messages.tabNav.audience,
      messages.tabNav.competitive,
    ]);
  });

  it("opens on the ROI forecast when no tab is requested", async () => {
    renderDashboard();

    await screen.findByRole("navigation");
    const headings = screen.getAllByRole("heading").map((heading) => heading.textContent);
    expect(headings).toEqual([
      messages.analyticsHeader.title,
      messages.roiCard.title,
      messages.roiCard.revenueBreakdown,
      messages.roiCard.impactFactors,
    ]);
  });

  it("links to the scheduling page with its optimal-times tab named", async () => {
    renderDashboard();

    const link = await screen.findByRole("link", { name: messages.bestTimesLink.label });
    expect(link).toHaveAttribute("href", "/dashboard/scheduling?tab=optimal");
  });

  it("asks the backend for its three predictive endpoints and nothing else", async () => {
    const requested = new Set<string>();
    const record = ({ request }: { request: Request }) => {
      requested.add(`${request.method} ${new URL(request.url).pathname}`);
    };
    server.events.on("request:start", record);

    renderDashboard();
    await screen.findByRole("navigation");
    server.events.removeListener("request:start", record);

    expect([...requested].sort()).toEqual([
      `GET ${PROXY}/analytics/cross-platform`,
      `GET ${PROXY}/analytics/roi`,
      `POST ${PROXY}/ai/predict-audience`,
    ]);
  });
});
