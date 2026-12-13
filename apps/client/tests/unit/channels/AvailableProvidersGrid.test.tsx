/**
 * @file AvailableProvidersGrid.test.tsx
 * @description Pins the call to action of the channels grid by the catalog's status of each
 *   Platform: TikTok, a Platform not yet offered, gets a disabled button named after its status
 *   that connects nothing, and an active Platform's button connects it. The Platforms are the
 *   catalog's own entries; the grid renders with the English catalog and `onConnect` is a spy.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import { getProviderConfig, type ProviderMetadata } from "@shared/types";
import { AvailableProvidersGrid } from "@/app/[locale]/dashboard/channels/components/AvailableProvidersGrid";
import { renderInLocale } from "../../intl-test-utils";

/** The catalog's entry of `id`; a missing one fails the test that asked for it. */
function catalogEntry(id: string): ProviderMetadata {
  const entry = getProviderConfig(id);
  if (!entry) throw new Error(`the Platform catalog has no entry "${id}"`);
  return entry;
}

describe("AvailableProvidersGrid", () => {
  const onConnect = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("gives TikTok a disabled button named after its status, and a click connects nothing", () => {
    renderInLocale(
      "en",
      <AvailableProvidersGrid
        providers={[catalogEntry("x"), catalogEntry("tiktok")]}
        onConnect={onConnect}
      />
    );
    const button = screen.getByRole("button", { name: "TikTok - Coming Soon" });

    fireEvent.click(button);

    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Coming Soon");
    expect(onConnect).not.toHaveBeenCalled();
  });

  it("connects an active Platform from its button", () => {
    const x = catalogEntry("x");
    renderInLocale(
      "en",
      <AvailableProvidersGrid providers={[x, catalogEntry("tiktok")]} onConnect={onConnect} />
    );

    fireEvent.click(screen.getByRole("button", { name: "Connect X (Twitter)" }));

    expect(onConnect).toHaveBeenCalledExactlyOnceWith(x);
  });
});
