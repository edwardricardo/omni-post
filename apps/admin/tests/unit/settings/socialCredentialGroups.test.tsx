/**
 * @file socialCredentialGroups.test.tsx
 * @description Pins the social credential groups of the settings form: the social tab offers one
 *   form per social group and none for TikTok; the overview counts the configured social groups
 *   out of as many as the form offers, in each locale, so a stored TikTok status counts for
 *   nothing; and a neighbour group still builds its fields from the catalog. The overview's case
 *   mocks the form's social groups with a list of another length than the real one; the rest
 *   renders with the English catalog.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook, screen } from "@testing-library/react";
import { NextIntlClientProvider, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";
import { SocialTab } from "@/components/settings/SocialTab";
import { buildFieldDefs } from "@/components/settings/constants";
import type { SettingsStatus } from "@/hooks/api/useSettings";

const CATALOGS = { en: enMessages, es: esMessages } as const;

function EnglishCatalog({ children }: { children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="en" messages={enMessages}>
      {children}
    </NextIntlClientProvider>
  );
}

function makeStatus(overrides: Partial<SettingsStatus> = {}): SettingsStatus {
  return { groups: {}, overallHealth: "partial", ...overrides };
}

/**
 * Renders a fresh copy of the overview on `locale` against a form whose social groups are
 * `socialGroups`; the overview reads the list from its module, so each list needs its own load.
 */
async function renderOverview(
  locale: keyof typeof CATALOGS,
  socialGroups: readonly string[],
  status: SettingsStatus
) {
  vi.resetModules();
  vi.doMock("@/components/settings/constants", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/components/settings/constants")>()),
    SOCIAL_GROUPS: socialGroups,
  }));
  const { NextIntlClientProvider: Provider } = await import("next-intl");
  const { OverviewTab } = await import("@/components/settings/OverviewTab");
  render(
    <Provider locale={locale} messages={CATALOGS[locale]}>
      <OverviewTab status={status} onNavigate={vi.fn()} />
    </Provider>
  );
}

describe("social credential groups", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.doUnmock("@/components/settings/constants");
    vi.resetModules();
  });

  it("offers one form per social group, none of them for TikTok", () => {
    render(<SocialTab />, { wrapper: EnglishCatalog });

    expect(screen.getAllByRole("button").map((section) => section.textContent)).toEqual([
      "Facebook",
      "Instagram",
      "X (Twitter)",
      "YouTube",
      "LinkedIn",
      "Snapchat",
      "Telegram",
      "Pinterest",
      "Bluesky",
      "Threads",
    ]);
  });

  it.each([
    ["en", "1/3 configured"],
    ["es", "1/3 configurados"],
  ] as const)(
    "counts in %s the configured social groups out of as many as the form offers, a stored TikTok status aside",
    async (locale, socialCount) => {
      await renderOverview(
        locale,
        ["SOCIAL_X", "SOCIAL_YOUTUBE", "SOCIAL_THREADS"],
        makeStatus({ groups: { SOCIAL_TIKTOK: true, SOCIAL_X: true } })
      );

      expect(
        screen.getByText(CATALOGS[locale].settings.tabs.social).closest("button")
      ).toHaveTextContent(socialCount);
    }
  );

  it("builds the fields of a neighbour group, YouTube, from the catalog", () => {
    const { result } = renderHook(() => useTranslations("settings"), { wrapper: EnglishCatalog });

    expect(buildFieldDefs("SOCIAL_YOUTUBE", result.current)).toEqual([
      { key: "clientId", label: "Client ID", isSecret: true },
      { key: "clientSecret", label: "Client Secret", isSecret: true },
      { key: "accessToken", label: "Access Token", isSecret: true },
    ]);
  });
});
