/**
 * @file builtInAdapters.test.ts
 * @description Pins `createBuiltInAdapters` on the real provider packages: one adapter per
 *   Platform, keyed in registration order by the lowercase name the adapter identifies itself by,
 *   and exactly the Platforms the catalog offers, so a Platform held in another status has none.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getOfferedProviderNames } from "@shared/types";
import { createBuiltInAdapters } from "../src/index.js";

const PLATFORMS = [
  "x",
  "instagram",
  "facebook",
  "youtube",
  "snapchat",
  "telegram",
  "pinterest",
  "linkedin",
  "bluesky",
  "threads",
];

describe("createBuiltInAdapters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the ten Platforms by lowercase name, in registration order", () => {
    expect(Object.keys(createBuiltInAdapters())).toEqual(PLATFORMS);
  });

  it("builds under each name the adapter that identifies itself by that name", () => {
    const identified = Object.entries(createBuiltInAdapters()).map(([name, adapter]) => [
      name,
      adapter.id,
    ]);

    expect(identified).toEqual(PLATFORMS.map((name) => [name, name]));
  });

  it("builds an adapter for every Platform the catalog offers and for no other", () => {
    const built = Object.keys(createBuiltInAdapters()).map((name) => name.toUpperCase());

    expect(built.toSorted()).toEqual([...getOfferedProviderNames()].toSorted());
    expect(built).not.toContain("TIKTOK");
  });

  it("builds new adapters on each call, so two composition roots share none", () => {
    const [first, second] = [createBuiltInAdapters(), createBuiltInAdapters()];

    expect(second.x).not.toBe(first.x);
    expect(second.threads).not.toBe(first.threads);
  });
});
