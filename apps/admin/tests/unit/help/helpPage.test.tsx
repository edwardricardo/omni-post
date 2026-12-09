/**
 * @file helpPage.test.tsx
 * @description Pins the help page's sections: the outbox section, opened, shows its title and
 *   each of its items as the English catalog gives them; no section, heading, link or text of the
 *   page speaks of webhooks, with every section open; and every section the page lists takes its
 *   title from the English and the Spanish catalog, in the page's order, with no message missing.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider, type IntlError } from "next-intl";
import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";
import HelpPage from "@/app/[locale]/(dashboard)/help/page";

const CATALOGS = { en: enMessages, es: esMessages } as const;

/** The sections the page lists, by their key in the help namespace, in the page's order. */
const LISTED_SECTIONS = [
  "dashboard",
  "accounts",
  "subscriptions",
  "pricing",
  "analytics",
  "security",
  "compliance",
  "outbox",
  "users",
  "maintenance",
  "logs",
] as const;

const OUTBOX = enMessages.help.outbox;

const reportIntlError = vi.fn<(error: IntlError) => void>();

/** Renders the help page on `locale` with its catalog; next-intl reports every error it meets. */
function renderHelp(locale: keyof typeof CATALOGS = "en") {
  render(
    <NextIntlClientProvider locale={locale} messages={CATALOGS[locale]} onError={reportIntlError}>
      <HelpPage />
    </NextIntlClientProvider>
  );
}

/** The accordion's toggles, one per section, in document order: the page's only buttons. */
function sectionToggles(): HTMLElement[] {
  return screen.getAllByRole("button");
}

/** The text of every element with `role` inside `container`, in document order. */
function textsByRole(container: HTMLElement, role: string): (string | null)[] {
  return within(container)
    .getAllByRole(role)
    .map((element) => element.textContent);
}

beforeEach(() => {
  reportIntlError.mockReset();
});

describe("help page", () => {
  it("shows the outbox section's title and, once opened, each of its items as the English catalog gives them", () => {
    renderHelp();

    fireEvent.click(screen.getByRole("button", { name: OUTBOX.title }));

    const section = screen.getByRole("region", { name: OUTBOX.title });
    expect(textsByRole(section, "listitem")).toEqual([...OUTBOX.shows, ...OUTBOX.actions]);
    expect(textsByRole(section, "term")).toEqual(OUTBOX.concepts.map((concept) => concept.term));
    expect(textsByRole(section, "definition")).toEqual(
      OUTBOX.concepts.map((concept) => concept.definition)
    );
  });

  it("shows no webhooks section, link or text when every section is open", () => {
    renderHelp();

    for (const toggle of sectionToggles()) fireEvent.click(toggle);

    expect(
      sectionToggles().filter((toggle) => toggle.getAttribute("aria-expanded") !== "true")
    ).toEqual([]);
    expect(screen.queryAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([]);
    expect(document.getElementById("help-heading-webhooks")).toBeNull();
    expect(document.body.textContent).not.toMatch(/webhook/i);
  });

  it.each(["en", "es"] as const)(
    "titles every section it lists, in order, from the %s catalog with no message missing",
    (locale) => {
      renderHelp(locale);

      expect(sectionToggles().map((toggle) => toggle.textContent)).toEqual(
        LISTED_SECTIONS.map((key) => CATALOGS[locale].help[key].title)
      );
      expect(reportIntlError.mock.calls).toEqual([]);
    }
  );
});
