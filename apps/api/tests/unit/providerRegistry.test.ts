#!/usr/bin/env tsx
/**
 * Unit Tests for Provider Registry Service
 * Tests provider metadata management, the built-in adapters, and health checking
 *
 * @file providerRegistry.test.ts
 * @description Tests for Provider Registry - Initialization & Built-in Providers
 * @layer infrastructure
 */

import { Socket } from "node:net";
import { describe, it, beforeAll, beforeEach, afterAll, afterEach, expect, vi } from "vitest";
import { ProviderRegistryService } from "../../src/providers/providerRegistry.js";
import { getOfferedProviderNames } from "@shared/types";

// ============================================================================
// Test Setup and Teardown
// ============================================================================

afterAll(async () => {
  // No persistent state to clean up — adapters are in-memory.
});

// ============================================================================
// Test Group 1: Initialization & Built-in Providers
// ============================================================================

describe("Provider Registry - Initialization & Built-in Providers", () => {
  it("should initialize with built-in providers", () => {
    const registry = new ProviderRegistryService();
    const providers = registry.getAllProviders();

    expect(providers.length >= 5).toBeTruthy();
  });

  it("holds an adapter for every Platform the catalog offers and for no other", () => {
    const registry = new ProviderRegistryService();
    const withAdapter = registry.getProvidersWithAdapters().map((p) => p.id.toUpperCase());

    expect([...withAdapter].sort()).toEqual([...getOfferedProviderNames()].sort());
  });

  it("holds no adapter for TikTok, which the catalog keeps as a Platform not yet offered", () => {
    const registry = new ProviderRegistryService();

    expect(registry.getAdapter("tiktok")).toBeUndefined();
    expect(registry.getAllProviders().map((p) => p.id)).toContain("tiktok");
  });
});

// ============================================================================
// Test Group 2: Adapter Management
// ============================================================================

describe("Provider Registry - Adapter Management", () => {
  it("should return providers with adapters", () => {
    const registry = new ProviderRegistryService();
    const providersWithAdapters = registry.getProvidersWithAdapters();

    expect(providersWithAdapters.length >= 5).toBeTruthy();
  });

  it("offers for mention search exactly the Platforms whose adapter searches mentions", () => {
    const registry = new ProviderRegistryService();

    expect(registry.getMentionSearchProviders().sort()).toEqual(["bluesky", "x"]);
  });

  it("follows the registered adapter: a Platform leaves the mention search with an adapter that cannot search, and enters with one that can", ({
    onTestFinished,
  }) => {
    const registry = new ProviderRegistryService();
    const searching = registry.getAdapter("x");
    const notSearching = registry.getAdapter("linkedin");
    if (!searching?.searchMentions || !notSearching)
      throw new Error("the registry holds no searching adapter for X or no adapter for LinkedIn");
    notSearching.searchMentions = searching.searchMentions;
    // X's search is a method of its class: an own property set to undefined hides it, and
    // deleting that property brings the class method back.
    Object.defineProperty(searching, "searchMentions", { value: undefined, configurable: true });
    onTestFinished(() => {
      delete searching.searchMentions;
      delete notSearching.searchMentions;
    });

    expect(registry.getMentionSearchProviders().sort()).toEqual(["bluesky", "linkedin"]);
  });
});

// ============================================================================
// Test Group 3: Provider Filtering & Queries
// ============================================================================

describe("Provider Registry - Filtering & Queries", () => {
  it("keeps TikTok in the catalog as coming soon, beside the active X", () => {
    const registry = new ProviderRegistryService();

    const statusOf = new Map(registry.getAllProviders().map((p) => [p.id, p.status]));

    expect(statusOf.get("tiktok")).toBe("coming_soon");
    expect(statusOf.get("x")).toBe("active");
  });
});

// ============================================================================
// Test Group 6: Health Checking
// ============================================================================

describe("Provider Registry - Health Checking", () => {
  let testRegistry: ProviderRegistryService;

  beforeAll(() => {
    testRegistry = new ProviderRegistryService();
  });

  // Every client of Node, `fetch` included, opens its connection here.
  beforeEach(() => {
    vi.spyOn(Socket.prototype, "connect").mockImplementation(() => {
      throw new Error("a health check opened a connection");
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens no connection while it checks every provider, since the credentials it sends are empty", async () => {
    await testRegistry.checkAllProvidersHealth();

    expect(vi.mocked(Socket.prototype.connect).mock.calls).toEqual([]);
  });

  it("should return health status for registered provider", async () => {
    const health = await testRegistry.checkProviderHealth("x");

    expect(health.healthy).toBe(true);
  });

  it("should return unhealthy for unknown provider", async () => {
    const health = await testRegistry.checkProviderHealth("unknown-provider-xyz");

    expect(health.healthy).toBe(false);
    expect(health.error !== undefined).toBeTruthy();
  });

  it("should include latency in health check", async () => {
    const health = await testRegistry.checkProviderHealth("x");

    expect(health.latency).toBeGreaterThanOrEqual(0);
  });

  it("should check all providers health", async () => {
    const healthMap = await testRegistry.checkAllProvidersHealth();

    expect(healthMap.size >= 5).toBeTruthy();
  });
});
