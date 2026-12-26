/**
 * @file platformContentProfile.test.ts
 * @description Unit tests for the content profiles in PLATFORM_CONTENT_PROFILES.
 * @layer infrastructure
 */

import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { PLATFORM_CONTENT_PROFILES } from "@core/domain/ai/PlatformContentProfile.js";

describe("PlatformContentProfile", () => {
  it("holds one profile for each of the eleven Platforms and no other", () => {
    assert.deepEqual(Object.keys(PLATFORM_CONTENT_PROFILES).sort(), [
      "BLUESKY",
      "FACEBOOK",
      "INSTAGRAM",
      "LINKEDIN",
      "PINTEREST",
      "SNAPCHAT",
      "TELEGRAM",
      "THREADS",
      "TIKTOK",
      "X",
      "YOUTUBE",
    ]);
  });

  it("gives every profile a positive length, a style and a structure", () => {
    for (const [name, profile] of Object.entries(PLATFORM_CONTENT_PROFILES)) {
      assert.ok(profile.maxChars > 0, `${name} maxChars must be positive`);
      assert.ok(profile.style.length > 0, `${name} style must not be empty`);
      assert.ok(profile.structure.length > 0, `${name} structure must not be empty`);
    }
  });
});
