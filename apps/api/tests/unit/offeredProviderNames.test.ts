/**
 * @file offeredProviderNames.test.ts
 * @description Pins the Platforms a plan can include: `getOfferedProviderNames` returns the
 *   provider names whose catalog entry is `active`, in the order of `PROVIDER_NAMES`, and leaves
 *   out a Platform the catalog holds in another status.
 * @layer infrastructure
 */
import { beforeEach, describe, it, expect, vi } from "vitest";
import { getOfferedProviderNames } from "@shared/types";

describe("getOfferedProviderNames", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the active Platforms in canonical order and leaves out TikTok, which is coming soon", () => {
    expect(getOfferedProviderNames()).toEqual([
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
    ]);
  });
});
