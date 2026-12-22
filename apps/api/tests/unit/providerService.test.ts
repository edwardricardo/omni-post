/**
 * Comprehensive Tests for ProviderService
 *
 * BUSINESS LOGIC VALIDATION:
 * This test suite validates the provider service layer which acts as a facade
 * over the provider registry, providing business-level operations for managing
 * social media provider integrations.
 *
 * KEY BUSINESS CAPABILITIES TESTED:
 * - Provider discovery and listing (all providers, active only, by capability)
 * - Provider metadata retrieval by id
 * - Error handling for invalid providers
 *
 * PROVIDER BUSINESS RULES:
 * - Active providers must have status === "active"
 *
 * DEPENDENCIES:
 * - Provider Registry: Real registry used (no mocking required)
 * - NO database required - pure service layer logic
 * - NO external API calls
 * - NO authentication required
 *
 * RUN COMMAND:
 * pnpm --filter @apps/api test apps/api/tests/unit/providerService.test.ts
 *
 * @module ProviderServiceTests
 * @category UnitTests
 *
 * @file providerService.test.ts
 * @description Tests for ProviderService - Get All Providers
 * @layer infrastructure
 */

import { describe, it, expect } from "vitest";
import type { PrismaClient } from "@infra/prisma";
import { ProviderService } from "../../src/providers/providerService.js";

/** Minimal Prisma mock — these tests only exercise registry methods, not DB queries */
const mockPrisma = {} as unknown as PrismaClient;

// ========================================
// TEST SUITE: Get All Providers
// ========================================

describe("ProviderService - Get All Providers", () => {
  it("should return list of providers with correct structure", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getAllProviders();

    expect(Array.isArray(result.providers)).toBeTruthy();
    expect(typeof result.total).toBe("number");
    expect(result.total).toBe(result.providers.length);
  });
});

// ========================================
// TEST SUITE: Get Active Providers
// ========================================

describe("ProviderService - Get Active Providers", () => {
  it("should return only active providers", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getActiveProviders();

    expect(Array.isArray(result.providers)).toBeTruthy();
    expect(result.providers.every((p) => p.status === "active")).toBeTruthy();
  });

  it("should return correct total count matching array length", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getActiveProviders();

    expect(result.total).toBe(result.providers.length);
  });
});

// ========================================
// TEST SUITE: Get Providers by Capability
// ========================================

describe("ProviderService - Get Providers by Capability", () => {
  it("should return providers with threading capability", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProvidersByCapability("threading");

    expect(result.capability).toBe("threading");
    expect(Array.isArray(result.providers)).toBeTruthy();
    expect(result.providers.every((p) => p.capabilities.threading === true)).toBeTruthy();
  });

  it("should return providers with publish capability", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProvidersByCapability("publish");

    expect(result.capability).toBe("publish");
    expect(result.providers.length > 0).toBeTruthy();
  });

  it("should return providers with schedule capability", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProvidersByCapability("schedule");

    expect(result.capability).toBe("schedule");
    expect(result.providers.every((p) => p.capabilities.schedule === true)).toBeTruthy();
  });

  it("should return providers with analytics capability", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProvidersByCapability("analytics");

    expect(result.capability).toBe("analytics");
    expect(result.providers.every((p) => p.capabilities.analytics === true)).toBeTruthy();
  });

  it("should return providers with stories capability", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProvidersByCapability("stories");

    expect(result.capability).toBe("stories");
    expect(result.providers.every((p) => p.capabilities.stories === true)).toBeTruthy();
  });

  it("answers the active Platforms only, so TikTok is not offered as able to publish", async () => {
    const service = new ProviderService(mockPrisma);

    const result = await service.getProvidersByCapability("publish");
    const ids = result.providers.map((p) => p.id);

    expect(ids).not.toContain("tiktok");
    expect(ids).toContain("x");
    expect(result.providers.every((p) => p.status === "active")).toBe(true);
    expect(result.total).toBe(result.providers.length);
  });
});

// ========================================
// TEST SUITE: Get Provider by ID
// ========================================

describe("ProviderService - Get Provider by ID", () => {
  it("should return X provider with correct metadata", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProviderById("x");

    expect(result.id).toBe("x");
    expect(result.name).toBe("x");
    expect(result.displayName).toBe("X (Twitter)");
  });

  it("should return Instagram provider with correct metadata", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProviderById("instagram");

    expect(result.id).toBe("instagram");
    expect(result.name).toBe("instagram");
    expect(result.displayName).toBe("Instagram");
  });

  it("should return null for unknown provider", async () => {
    const service = new ProviderService(mockPrisma);
    const result = await service.getProviderById("nonexistent");

    expect(result).toBe(null);
  });
});
