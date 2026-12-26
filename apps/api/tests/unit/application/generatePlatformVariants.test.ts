/**
 * @file generatePlatformVariants.test.ts
 * @description Unit tests for the content profiles in PLATFORM_CONTENT_PROFILES.
 * @layer infrastructure
 */

import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { PLATFORM_CONTENT_PROFILES } from "@core/domain/ai/PlatformContentProfile.js";

describe("PlatformContentProfile", () => {
  it("all 10 platforms have profiles defined", () => {
    const platforms = [
      "X",
      "INSTAGRAM",
      "FACEBOOK",
      "YOUTUBE",
      "TIKTOK",
      "LINKEDIN",
      "PINTEREST",
      "SNAPCHAT",
      "TELEGRAM",
      "BLUESKY",
    ];
    for (const p of platforms) {
      assert.ok(PLATFORM_CONTENT_PROFILES[p], `Profile missing for ${p}`);
    }
  });

  it("all profiles have required fields", () => {
    for (const [name, profile] of Object.entries(PLATFORM_CONTENT_PROFILES)) {
      assert.ok(profile.maxChars > 0, `${name} maxChars must be positive`);
      assert.ok(profile.style.length > 0, `${name} style must not be empty`);
      assert.ok(profile.structure.length > 0, `${name} structure must not be empty`);
    }
  });
});
