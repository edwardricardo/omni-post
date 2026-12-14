/**
 * @file customPlanProviderOptions.test.tsx
 * @description Pins the Platforms a custom plan sells: the option list as it stands, TikTok not
 *   among them, and the custom-plan tab that offers one chip per option and toggles the Platform
 *   clicked. The tab renders with the English catalog; its callbacks are spies.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { CustomPlanTab } from "@/app/[locale]/dashboard/settings/billing/components/CustomPlanTab";
import { PROVIDER_OPTIONS } from "@/app/[locale]/dashboard/settings/billing/utils/pricing";
import { renderInLocale } from "../../intl-test-utils";

type CustomPlanTabProps = ComponentProps<typeof CustomPlanTab>;

function makeTabProps(overrides: Partial<CustomPlanTabProps> = {}): CustomPlanTabProps {
  return {
    selectedProviders: new Set<string>(),
    accountCount: 1,
    cycle: "monthly",
    checkoutGateway: "stripe",
    isCheckoutPending: false,
    onToggleProvider: vi.fn(),
    onAccountCountChange: vi.fn(),
    onCycleChange: vi.fn(),
    onCheckout: vi.fn(),
    ...overrides,
  };
}

describe("custom plan Platform options", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sells exactly the listed Platforms, in display order, with no TikTok option", () => {
    expect(PROVIDER_OPTIONS).toEqual([
      "X",
      "INSTAGRAM",
      "FACEBOOK",
      "YOUTUBE",
      "LINKEDIN",
      "PINTEREST",
      "SNAPCHAT",
      "TELEGRAM",
      "BLUESKY",
    ]);
  });

  it("offers one chip per option and toggles the Platform clicked", () => {
    const onToggleProvider = vi.fn();
    renderInLocale("en", <CustomPlanTab {...makeTabProps({ onToggleProvider })} />);
    const chipGroup = screen.getByRole("heading", { name: "Select providers" }).parentElement;
    if (!chipGroup) throw new Error("the provider heading renders outside its chip group");
    const chips = within(chipGroup).getAllByRole("button");

    fireEvent.click(screen.getByRole("button", { name: "LINKEDIN" }));

    expect(chips.map((chip) => chip.textContent)).toEqual([...PROVIDER_OPTIONS]);
    expect(onToggleProvider).toHaveBeenCalledExactlyOnceWith("LINKEDIN");
  });
});
