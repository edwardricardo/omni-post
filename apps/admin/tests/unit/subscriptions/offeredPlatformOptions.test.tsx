/**
 * @file offeredPlatformOptions.test.tsx
 * @description Pins the Platforms the admin portal's two plan pickers offer: the custom tab of
 *   the change-plan dialog and the bundle form of the pricing page list the Platforms the shared
 *   catalog marks `active`, in the catalog's order, and no Platform in another status. Mocks
 *   `global.fetch` for the pricing-tiers request both pickers send; next-intl's navigation is a
 *   stand-in.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { AnchorHTMLAttributes, ReactElement } from "react";
import { PROVIDER_NAMES } from "@shared/types";
import enMessages from "@/messages/en.json";
import PricingPage from "@/app/[locale]/(dashboard)/pricing/page";
import { ChangePlanDialog } from "@/components/subscriptions/ChangePlanDialog";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** The Platforms the catalog marks `active`: every Platform but TikTok, which is `coming_soon`. */
const OFFERED_PLATFORMS = [
  "X",
  "INSTAGRAM",
  "FACEBOOK",
  "YOUTUBE",
  "LINKEDIN",
  "PINTEREST",
  "SNAPCHAT",
  "TELEGRAM",
  "BLUESKY",
  "THREADS",
];

const mockFetch = vi.fn();

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

function renderWithProviders(ui: ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" messages={enMessages}>
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

/** The Platform names the rendered buttons carry, in document order. */
function platformButtonLabels(): string[] {
  const names: readonly string[] = PROVIDER_NAMES;
  return screen
    .getAllByRole("button")
    .map((button) => button.textContent ?? "")
    .filter((label) => names.includes(label));
}

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(
    jsonResponse({ ok: true, data: { providerTiers: [], accountTiers: [], bundles: [] } })
  );
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Platforms the admin plan pickers offer", () => {
  it("lists only the active Platforms in the custom tab of the change-plan dialog", async () => {
    renderWithProviders(
      <ChangePlanDialog
        accountId="acc-1"
        accountName="Acme"
        open
        onOpenChange={vi.fn()}
        onSuccess={vi.fn()}
      />
    );

    await screen.findByText(enMessages.changePlan.selectPlatforms);

    expect(platformButtonLabels()).toEqual(OFFERED_PLATFORMS);
    expect(screen.getByText(`0 / ${String(OFFERED_PLATFORMS.length)}`)).toBeInTheDocument();
  });

  it("lists only the active Platforms in the bundle form of the pricing page", async () => {
    renderWithProviders(<PricingPage />);

    fireEvent.click(await screen.findByRole("tab", { name: enMessages.pricing.tabs.bundles }));
    fireEvent.click(
      await screen.findByRole("button", { name: enMessages.pricing.bundles.newBundle })
    );
    await screen.findByRole("dialog");

    expect(platformButtonLabels()).toEqual(OFFERED_PLATFORMS);
  });
});
