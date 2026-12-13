/**
 * @file PlatformPreview.test.tsx
 * @description Pins the composer preview's dispatch by Platform: a Platform with a preview of its
 *   own renders it, and a Platform with none, TikTok among them, renders what an unknown Platform
 *   renders, the default branch. Each preview renders alone, with the English catalog.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { PlatformPreview } from "@/components/editor/PlatformPreview";
import { renderInLocale } from "../../intl-test-utils";

type PlatformPreviewProps = ComponentProps<typeof PlatformPreview>;

/** An identifier no catalog entry and no preview component knows. */
const UNKNOWN_PLATFORM = "not-a-platform";

function makePreviewProps(overrides: Partial<PlatformPreviewProps> = {}): PlatformPreviewProps {
  return {
    content: "Launch day is here #omnipost",
    mediaFiles: [],
    selectedProviders: [],
    userInfo: { name: "Ada Lovelace", username: "ada" },
    ...overrides,
  };
}

/** Renders the preview with `platform` as its only selection and returns its markup. */
function previewMarkup(platform: string): string {
  const { container, unmount } = renderInLocale(
    "en",
    <PlatformPreview {...makePreviewProps({ selectedProviders: [platform] })} />
  );
  const markup = container.innerHTML;
  unmount();
  return markup;
}

describe("PlatformPreview", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders for TikTok, which has no preview of its own, what an unknown Platform renders", () => {
    expect(previewMarkup("tiktok")).toBe(previewMarkup(UNKNOWN_PLATFORM));
  });

  it("renders Instagram's own preview rather than the default one", () => {
    expect(previewMarkup("instagram")).not.toBe(previewMarkup(UNKNOWN_PLATFORM));
  });
});
