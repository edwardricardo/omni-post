/**
 * Provider Registry Tests
 *
 * Tests the Provider Registry System including:
 * - Getting all providers
 * - Error handling
 *
 * @file providerRegistry.live.test.ts
 * @description Tests for Provider Registry System
 * @layer infrastructure
 */

import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { checkApiAvailable, getBaseUrl } from "./testUtils.js";

const BASE_URL = getBaseUrl();

describe("Provider Registry System", () => {
  let apiAvailable = false;

  before(async () => {
    apiAvailable = await checkApiAvailable();
    if (apiAvailable) {
      // stdout is the node:test runner's message channel; diagnostics go to stderr (DEF-83).
      console.error("✅ API is available - running integration tests");
    } else {
      console.warn("⚠️  API not available - integration tests will be skipped");
    }
  });

  // Helper to skip if API unavailable
  const skipIfUnavailable = (t: any): boolean => {
    if (!apiAvailable) {
      t.skip("API not available");
      return true;
    }
    return false;
  };

  describe("Get All Providers", () => {
    it("should return all providers", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);

      assert.strictEqual(response.ok, true, `HTTP ${response.status}`);

      const json = await response.json();

      assert.ok(json.ok, "Should have ok: true");
      assert.ok(json.data.providers, "Should have providers array");
      assert.ok(Array.isArray(json.data.providers), "Providers should be an array");
    });

    it("should include expected number of providers", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);
      const json = await response.json();

      assert.strictEqual(
        json.data.providers.length,
        11,
        `Expected 11 providers, got ${json.data.providers.length}`
      );
    });

    it("should include X provider as active", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);
      const json = await response.json();

      const xProvider = json.data.providers.find((p: any) => p.id === "x");

      assert.ok(xProvider, "Should have X provider");
      assert.strictEqual(xProvider.status, "active", "X provider should be active");
    });

    it("should include LinkedIn as active", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);
      const json = await response.json();

      const linkedinProvider = json.data.providers.find((p: any) => p.id === "linkedin");

      assert.ok(linkedinProvider, "Should have LinkedIn provider");
      assert.strictEqual(linkedinProvider.status, "active", "LinkedIn should be active");
    });

    it("should complete within reasonable time", async (t) => {
      if (skipIfUnavailable(t)) return;
      const startTime = Date.now();
      await fetch(`${BASE_URL}/providers`);
      const duration = Date.now() - startTime;

      assert.ok(duration < 1000, `Request took ${duration}ms, should be under 1000ms`);
    });
  });

  describe("Error Handling", () => {
    it("should handle malformed requests", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers//`);

      // Should return either 404 or 400
      assert.ok(
        response.status === 404 || response.status === 400,
        "Should handle malformed requests"
      );
    });
  });

  describe("Response Format", () => {
    it("should return JSON content type", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);
      const contentType = response.headers.get("content-type");

      assert.ok(contentType?.includes("application/json"), "Should return JSON content type");
    });

    it("should have consistent response structure", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);
      const json = await response.json();

      assert.ok(json.ok, "Should have ok: true");
      assert.ok(json.data.providers, "Should have providers property");
      assert.ok(Array.isArray(json.data.providers), "Providers should be an array");
    });

    it("should include provider metadata", async (t) => {
      if (skipIfUnavailable(t)) return;
      const response = await fetch(`${BASE_URL}/providers`);
      const json = await response.json();

      if (json.data.providers.length > 0) {
        const provider = json.data.providers[0];
        assert.ok(provider.id, "Provider should have id");
        assert.ok(provider.status, "Provider should have status");
      }
    });
  });

  describe("Performance", () => {
    it("should respond to all providers within 500ms", async (t) => {
      if (skipIfUnavailable(t)) return;
      const startTime = Date.now();
      await fetch(`${BASE_URL}/providers`);
      const duration = Date.now() - startTime;

      assert.ok(duration < 500, `Request took ${duration}ms, should be under 500ms`);
    });

    it("should handle concurrent requests", async (t) => {
      if (skipIfUnavailable(t)) return;
      const requests = [
        fetch(`${BASE_URL}/providers`),
        fetch(`${BASE_URL}/providers`),
        fetch(`${BASE_URL}/providers`),
      ];

      const responses = await Promise.all(requests);

      assert.ok(
        responses.every((r) => r.ok),
        "All concurrent requests should succeed"
      );
    });
  });
});
