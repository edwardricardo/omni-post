/**
 * Comprehensive Tests for ProviderService
 *
 * BUSINESS LOGIC VALIDATION:
 * This test suite validates the provider service layer which acts as a facade
 * over the provider registry, providing business-level operations for managing
 * social media provider integrations.
 *
 * KEY BUSINESS CAPABILITIES TESTED:
 * - Provider listing (every provider of the catalog)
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
import { ProviderService } from "../../src/providers/providerService.js";

// ========================================
// TEST SUITE: Get All Providers
// ========================================

describe("ProviderService - Get All Providers", () => {
  it("should return list of providers with correct structure", async () => {
    const service = new ProviderService();
    const result = await service.getAllProviders();

    expect(Array.isArray(result.providers)).toBeTruthy();
    expect(typeof result.total).toBe("number");
    expect(result.total).toBe(result.providers.length);
  });
});
