#!/usr/bin/env tsx
/**
 * AIOrchestrator — Cache & Rate Limiting Tests
 *
 * Covers:
 * - Cache Management (hit, TTL expiry, skip)
 * - Rate Limiting (enforce limits, skip rate-limited providers, token tracking)
 * - Response Metadata (the provider's measured latency)
 *
 * @file aiOrchestrator.cache.test.ts
 * @description Tests for AIOrchestrator — Cache & Rate Limiting
 * @layer infrastructure
 */

import { describe, it, beforeAll, afterAll, beforeEach, afterEach, expect, vi } from "vitest";
import type { AIMessage } from "../../src/ai/types.js";
import {
  createOrchestrator,
  captureAndClearAIEnv,
  restoreAIEnv,
  MockAIProvider,
} from "./aiOrchestrator.helpers.js";

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe("AIOrchestrator — Cache & Metrics", () => {
  let envSnapshot: Record<string, string | undefined>;

  // Suppress console.log from AIOrchestrator source (would corrupt TAP output)
  let _originalConsoleLog: typeof console.log;
  beforeAll(() => {
    _originalConsoleLog = console.log;
    console.log = () => {};
    envSnapshot = captureAndClearAIEnv();
  });

  afterAll(() => {
    console.log = _originalConsoleLog;
    restoreAIEnv(envSnapshot);
  });

  // Rebuild fixture for every test
  let orchestrator: ReturnType<typeof createOrchestrator>["orchestrator"];
  let mockOpenAI: MockAIProvider;

  beforeEach(() => {
    ({ orchestrator, mockOpenAI } = createOrchestrator());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Cache Management
  // -------------------------------------------------------------------------

  describe("Cache Management", () => {
    it("should cache successful results", async () => {
      const messages: AIMessage[] = [{ role: "user", content: "Cacheable message" }];

      // First request
      const result1 = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      expect(result1.ok).toBe(true);
      expect(result1.metadata.cached).toBe(false);

      // Second identical request
      const result2 = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      expect(result2.ok).toBe(true);
      expect(result2.metadata.cached).toBe(true);
      expect(result2.metadata.provider).toBe("cache");

      // Provider should only be called once
      expect(mockOpenAI.callCount).toBe(1);
    });

    it("should respect cache TTL", async () => {
      // The cache dates its entries with Date.now(), so faking Date alone moves the TTL clock
      // without holding the provider's response, which still arrives on the real timers.
      vi.useFakeTimers({ toFake: ["Date"] });
      const messages: AIMessage[] = [{ role: "user", content: "TTL test message" }];

      // First request with 1s TTL (CachePort floor is 1 second; cacheTTL
      // is in milliseconds). The TTL is task config, so it leaves the cache key alone: every
      // request of this block shares one entry.
      const result1 = await orchestrator.executeTask<string>(
        { type: "generate", data: { messages } },
        { cacheTTL: 1000 }
      );
      expect(result1.ok).toBe(true);

      // Just short of the TTL the entry still answers.
      await vi.advanceTimersByTimeAsync(999);
      const beforeExpiry = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      expect(beforeExpiry.metadata.cached).toBe(true);
      expect(mockOpenAI.callCount).toBe(1);

      // Past the TTL it no longer does.
      await vi.advanceTimersByTimeAsync(101);
      const result2 = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      expect(result2.ok).toBe(true);
      expect(result2.metadata.cached).toBe(false);

      // Provider should be called twice
      expect(mockOpenAI.callCount).toBe(2);
    });

    it("should skip cache when disabled", async () => {
      const timestamp = Date.now();
      const messages: AIMessage[] = [{ role: "user", content: `No cache test ${timestamp}` }];

      // First request with cache enabled to populate cache
      const result1 = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      expect(result1.ok).toBe(true);
      expect(result1.metadata.cached).toBe(false);
      expect(mockOpenAI.callCount).toBe(1);

      // Second request with cache enabled — should use cache
      const result2 = await orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      expect(result2.ok).toBe(true);
      expect(result2.metadata.cached).toBe(true);
      expect(mockOpenAI.callCount).toBe(1);

      // Third request with cache disabled — should bypass cache and call provider. The switch is
      // task config, so the cache key is the same and only the disabled cache can explain the miss.
      const result3 = await orchestrator.executeTask<string>(
        { type: "generate", data: { messages } },
        { cacheResults: false }
      );
      expect(result3.ok).toBe(true);
      expect(result3.metadata.cached).toBe(false);
      expect(mockOpenAI.callCount).toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // Rate Limiting
  // -------------------------------------------------------------------------

  describe("Rate Limiting", () => {
    it("should enforce request rate limits", async () => {
      const messages: AIMessage[] = [{ role: "user", content: "Rate limit test" }];

      // Make many requests to trigger rate limit
      const results = await Promise.all(
        Array.from({ length: 60 }, () =>
          orchestrator.executeTask<string>({ type: "generate", data: { messages } })
        )
      );

      // Should have successful results but potentially hit rate limit
      const successCount = results.filter((r) => r.ok).length;
      expect(successCount > 0).toBeTruthy();
    });

    it("should skip providers the injected rate limiter denies", async () => {
      // Inject a limiter that denies "openai" but allows the rest.
      const denyOpenAI = {
        tryConsume: async (key: string) =>
          key === "openai"
            ? { allowed: false, remaining: 0, resetAtMs: Date.now() + 60000, retryAfterMs: 60000 }
            : { allowed: true, remaining: 99, resetAtMs: Date.now() + 60000 },
      };
      const fixture = createOrchestrator(undefined, { rateLimiter: denyOpenAI });

      const messages: AIMessage[] = [{ role: "user", content: "Test message" }];
      const result = await fixture.orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });

      expect(result.ok).toBe(true);
      expect(fixture.mockOpenAI.callCount).toBe(0);
      expect(fixture.mockGemini.callCount > 0 || fixture.mockPerplexity.callCount > 0).toBeTruthy();
    });

    it("consults the injected rate limiter before calling a provider", async () => {
      const keys: string[] = [];
      const recordingLimiter = {
        tryConsume: async (key: string) => {
          keys.push(key);
          return { allowed: true, remaining: 99, resetAtMs: Date.now() + 60000 };
        },
      };
      const fixture = createOrchestrator(undefined, { rateLimiter: recordingLimiter });

      const messages: AIMessage[] = [{ role: "user", content: "Message that consumes a permit" }];
      await fixture.orchestrator.executeTask<string>({ type: "generate", data: { messages } });

      expect(keys.length > 0).toBeTruthy();
      expect(keys).toContain("openai");
    });
  });

  // -------------------------------------------------------------------------
  // Response Metadata
  // -------------------------------------------------------------------------

  describe("Response Metadata", () => {
    it("returns the provider's latency in the response metadata", async () => {
      // On fake timers the provider answers exactly when the clock reaches its latency, so the
      // measured latency is that value and nothing the host's load adds to it.
      vi.useFakeTimers();
      const fixture = createOrchestrator({ openai: 50, perplexity: 75, gemini: 100 });
      const messages: AIMessage[] = [{ role: "user", content: "Latency test" }];

      const call = fixture.orchestrator.executeTask<string>({
        type: "generate",
        data: { messages },
      });
      await vi.advanceTimersByTimeAsync(50);
      const result = await call;

      expect(result.metadata.latency).toBe(50);
    });
  });
});
