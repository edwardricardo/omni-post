#!/usr/bin/env tsx
/**
 * Unit Tests for Provider Registry Service
 * Tests provider metadata management, the built-in adapters, and health checking
 *
 * @file providerRegistry.test.ts
 * @description Tests for Provider Registry - Initialization & Built-in Providers
 * @layer infrastructure
 */

import { describe, it, beforeAll, afterAll, expect } from "vitest";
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
    expect(registry.getProvider("tiktok")?.id).toBe("tiktok");
  });

  it("should get specific provider by ID", () => {
    const registry = new ProviderRegistryService();
    const xProvider = registry.getProvider("x");

    expect(xProvider !== undefined).toBeTruthy();
    expect(xProvider.id).toBe("x");
  });

  it("should return undefined for unknown provider ID", () => {
    const registry = new ProviderRegistryService();
    const unknown = registry.getProvider("unknown-provider-xyz");

    expect(unknown).toBe(undefined);
  });
});

// ============================================================================
// Test Group 2: Adapter Management
// ============================================================================

describe("Provider Registry - Adapter Management", () => {
  it("should return undefined for unknown provider adapter", () => {
    const registry = new ProviderRegistryService();
    const unknown = registry.getAdapter("unknown-provider-xyz");

    expect(unknown).toBe(undefined);
  });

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
  it("should get only active providers", () => {
    const registry = new ProviderRegistryService();
    const activeProviders = registry.getActiveProviders();
    const allActive = activeProviders.every((p) => p.status === "active");

    expect(allActive).toBeTruthy();
    expect(activeProviders.length > 0).toBeTruthy();
  });

  it("keeps TikTok in the catalog as coming soon and out of the active Platforms", () => {
    const registry = new ProviderRegistryService();

    const activeIds = registry.getActiveProviders().map((p) => p.id);

    expect(registry.getProvider("tiktok")?.status).toBe("coming_soon");
    expect(activeIds).not.toContain("tiktok");
    expect(activeIds).toContain("x");
  });

  it("should check if individual provider supports capability", () => {
    const registry = new ProviderRegistryService();
    const xThreading = registry.supportsCapability("x", "threading");

    expect(xThreading).toBe(true);
  });

  it("should return false for capability check on unknown provider", () => {
    const registry = new ProviderRegistryService();
    const result = registry.supportsCapability("unknown-provider-xyz", "threading");

    expect(result).toBe(false);
  });
});

// ============================================================================
// Test Group 4: Provider Limits & Validation
// ============================================================================

describe("Provider Registry - Limits & Validation", () => {
  it("should return correct character limit for X/Twitter", () => {
    const registry = new ProviderRegistryService();
    const charLimit = registry.getCharLimit("x");

    expect(charLimit).toBe(280);
  });

  it("should return default character limit for unknown provider", () => {
    const registry = new ProviderRegistryService();
    const charLimit = registry.getCharLimit("unknown-provider-xyz");

    expect(charLimit).toBe(280);
  });
});

// ============================================================================
// Test Group 5: Threading Logic
// ============================================================================

describe("Provider Registry - Threading Logic", () => {
  it("should return false for short content", () => {
    const registry = new ProviderRegistryService();
    const needsThread = registry.needsThreading("x", "Short tweet");

    expect(needsThread).toBe(false);
  });

  it("should return true for long content on X", () => {
    const registry = new ProviderRegistryService();
    const longContent = "a".repeat(500); // Exceeds X's 280 char limit
    const needsThread = registry.needsThreading("x", longContent);

    expect(needsThread).toBe(true);
  });

  it("should calculate thread size 1 for short content", () => {
    const registry = new ProviderRegistryService();
    const threadSize = registry.calculateThreadSize("x", "Short tweet");

    expect(threadSize).toBe(1);
  });

  it("should calculate thread size 2 for content exactly 2x limit", () => {
    const registry = new ProviderRegistryService();
    const longContent = "a".repeat(560); // Exactly 2x X's 280 char limit
    const threadSize = registry.calculateThreadSize("x", longContent);

    expect(threadSize).toBe(2);
  });

  it("should round up thread size calculation", () => {
    const registry = new ProviderRegistryService();
    const longContent = "a".repeat(420); // 1.5x X's 280 char limit
    const threadSize = registry.calculateThreadSize("x", longContent);

    expect(threadSize).toBe(2);
  });

  it("should return false for unknown provider threading", () => {
    const registry = new ProviderRegistryService();
    const needsThread = registry.needsThreading("unknown-provider-xyz", "a".repeat(500));

    expect(needsThread).toBe(false);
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

  it("should return health status for registered provider", async () => {
    const health = await testRegistry.checkProviderHealth("x");

    expect(health.healthy === true || health.healthy === false).toBeTruthy();
  });

  it("should return unhealthy for unknown provider", async () => {
    const health = await testRegistry.checkProviderHealth("unknown-provider-xyz");

    expect(health.healthy).toBe(false);
    expect(health.error !== undefined).toBeTruthy();
  });

  it("should include latency in health check", async () => {
    const health = await testRegistry.checkProviderHealth("x");

    expect(typeof health.latency === "number" || health.latency === undefined).toBeTruthy();
  });

  it("should check all providers health", async () => {
    const healthMap = await testRegistry.checkAllProvidersHealth();

    expect(healthMap.size >= 5).toBeTruthy();
  });
});
