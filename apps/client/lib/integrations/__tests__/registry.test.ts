/**
 * @file registry.test.ts
 * @description Pins the integration registry of the client portal: the cards the integrations
 *              page offers, in their order and each with its category, and that every card a
 *              customer can open leads to a page of the portal. A card added back, removed or
 *              moved to another category fails the first case; one with no name, no feature or
 *              a coming-soon mark of its own fails the second; a live card whose settings path
 *              has no `page.tsx` under `app/[locale]` fails the third.
 * @layer infrastructure
 */

import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { INTEGRATIONS } from "../registry";

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const LOCALE_ROUTES = path.join(APP_ROOT, "app", "[locale]");

/** The `page.tsx` the App Router serves for a portal path such as `/dashboard/assets`. */
function pageFileOf(settingsPath: string): string {
  return path.join(LOCALE_ROUTES, ...settingsPath.split("/").filter(Boolean), "page.tsx");
}

describe("INTEGRATIONS", () => {
  it("offers exactly zapier, make, google-drive, oidc, slack and notion, in that order and with their categories", () => {
    const cards = INTEGRATIONS.map(({ id, category }) => [id, category]);

    expect(cards).toStrictEqual([
      ["zapier", "automation"],
      ["make", "automation"],
      ["google-drive", "storage"],
      ["oidc", "security"],
      ["slack", "coming_soon"],
      ["notion", "coming_soon"],
    ]);
  });

  it("gives every card a name and at least one feature", () => {
    const incomplete = INTEGRATIONS.filter(
      ({ name, features }) =>
        name.trim() === "" || features.length === 0 || features.some((text) => text.trim() === "")
    );

    expect(incomplete).toStrictEqual([]);
  });

  it("marks slack and notion alone as coming soon", () => {
    const comingSoon = INTEGRATIONS.filter(({ isComingSoon }) => isComingSoon === true);

    expect(comingSoon.map(({ id }) => id)).toStrictEqual(["slack", "notion"]);
  });

  it("leads no live card out of the dashboard", () => {
    const outside = INTEGRATIONS.filter(
      ({ isComingSoon, settingsPath }) =>
        isComingSoon !== true && !settingsPath.startsWith("/dashboard/")
    );

    expect(outside).toStrictEqual([]);
  });

  it("leads every card that is not coming soon to a settings path whose page exists in the portal", () => {
    const liveCards = INTEGRATIONS.filter((integration) => integration.isComingSoon !== true);

    // A path that is not absolute would resolve to the locale's home page and pass unseen.
    const withoutPage = liveCards
      .filter(
        ({ settingsPath }) => !settingsPath.startsWith("/") || !existsSync(pageFileOf(settingsPath))
      )
      .map(({ id, settingsPath }) => ({ id, settingsPath }));

    expect(liveCards.length).toBeGreaterThan(0);
    expect(withoutPage).toStrictEqual([]);
  });
});
