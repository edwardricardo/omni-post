/**
 * Shared test helpers for AIOrchestrator test suites.
 *
 * Provides the MockAIProvider class and an `createOrchestrator()` factory
 * so every test file can initialize its own isolated AIOrchestrator instance
 * without duplicating setup code.
 *
 * @file aiOrchestrator.helpers.ts
 * @description Test helpers for ai orchestrator helpers
 * @layer infrastructure
 */

import { AIOrchestrator } from "../../src/ai/orchestrator.js";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";
import { InMemoryCacheAdapter } from "@adapters/cache-redis";
import type { RateLimiterPort } from "@ports/core";
import type { AIProvider, AIMessage } from "../../src/ai/types.js";

// ---------------------------------------------------------------------------
// Mock AI Provider implementation
// ---------------------------------------------------------------------------

export class MockAIProvider implements AIProvider {
  name: "openai" | "anthropic" | "perplexity" | "gemini";
  private _isAvailable: boolean;
  private shouldFail: boolean;
  private latency: number;
  callCount: number;
  lastRequest: any;

  constructor(
    name: "openai" | "anthropic" | "perplexity" | "gemini",
    isAvailable = true,
    shouldFail = false,
    latency = 100
  ) {
    this.name = name;
    this._isAvailable = isAvailable;
    this.shouldFail = shouldFail;
    this.latency = latency;
    this.callCount = 0;
    this.lastRequest = null;
  }

  /**
   * @method isAvailable
   * @description Answers the availability the test set, so the orchestrator skips or uses this
   *   provider on the test's say.
   * @returns Whether the provider reports itself available.
   */
  async isAvailable(): Promise<boolean> {
    return this._isAvailable;
  }

  /**
   * @method setAvailable
   * @description Sets the availability `isAvailable` answers from now on.
   * @param available - Whether the provider reports itself available.
   */
  setAvailable(available: boolean): void {
    this._isAvailable = available;
  }

  /**
   * @method setShouldFail
   * @description Makes every later call throw before answering, or answer again.
   * @param fail - Whether each call throws a provider failure.
   */
  setShouldFail(fail: boolean): void {
    this.shouldFail = fail;
  }

  /**
   * @description Holds a call for this provider's configured latency, as a remote model API would.
   * @returns A promise that resolves once the latency has passed.
   */
  private respondAfterLatency(): Promise<void> {
    // The orchestrator measures each call with Date.now() and answers the measure as the response's
    // latency. The case of aiOrchestrator.cache.test.ts that asserts on it fakes the timers and
    // advances them by exactly this latency, so its result never depends on the host.
    // fixed-wait: latency-injection — the double stands for a model API that takes time to answer
    return new Promise((resolve) => setTimeout(resolve, this.latency));
  }

  /**
   * @method generateText
   * @description Counts the call, records the request, and answers with text naming this
   *   provider and the last message after its latency; throws a provider failure when set to fail.
   * @param messages - The conversation; the last message is echoed in the answer.
   * @param _options - Generation options; unused.
   * @returns The generated text.
   */
  async generateText(messages: AIMessage[], _options?: any): Promise<string> {
    this.callCount++;
    this.lastRequest = { type: "generate", messages };

    if (this.shouldFail) {
      throw new Error(`${this.name} provider failed`);
    }

    await this.respondAfterLatency();
    return `Generated text from ${this.name}: ${messages[messages.length - 1]?.content || ""}`;
  }

  /**
   * @method reset
   * @description Clears the call count and the last request, and makes the provider available
   *   and answering again.
   */
  reset(): void {
    this.callCount = 0;
    this.lastRequest = null;
    this._isAvailable = true;
    this.shouldFail = false;
  }
}

// ---------------------------------------------------------------------------
// Factory: creates a fresh AIOrchestrator with 3 injected mock providers
// ---------------------------------------------------------------------------

export interface OrchestratorFixture {
  orchestrator: AIOrchestrator;
  mockOpenAI: MockAIProvider;
  mockPerplexity: MockAIProvider;
  mockGemini: MockAIProvider;
}

/**
 * @description Builds an AIOrchestrator over three fresh mock providers, an in-memory cache and
 *   a no-op scheduler.
 * @param latencies - Each mock provider's latency, in milliseconds.
 * @param opts - The rate limiter to inject, when the test exercises throttling.
 * @returns The orchestrator and the three mock providers behind it.
 */
export function createOrchestrator(
  latencies = { openai: 50, perplexity: 75, gemini: 100 },
  opts: { rateLimiter?: RateLimiterPort } = {}
): OrchestratorFixture {
  const mockOpenAI = new MockAIProvider("openai", true, false, latencies.openai);
  const mockPerplexity = new MockAIProvider("perplexity", true, false, latencies.perplexity);
  const mockGemini = new MockAIProvider("gemini", true, false, latencies.gemini);

  const providers = new Map<string, AIProvider>();
  providers.set("openai", mockOpenAI);
  providers.set("perplexity", mockPerplexity);
  providers.set("gemini", mockGemini);

  const orchestrator = new AIOrchestrator(
    providers,
    new NoopBackgroundTaskScheduler(),
    new InMemoryCacheAdapter(),
    undefined,
    undefined,
    opts.rateLimiter
  );

  return { orchestrator, mockOpenAI, mockPerplexity, mockGemini };
}

// ---------------------------------------------------------------------------
// Shared env setup / teardown
// ---------------------------------------------------------------------------

/**
 * @description Captures and clears the AI provider keys, so real providers don't init during
 *   tests.
 * @returns The keys as they were, for restoreAIEnv().
 */
export function captureAndClearAIEnv(): Record<string, string | undefined> {
  const snapshot = {
    OPENAI_API_KEY: process.env.OPENAI_API_KEY,
    PERPLEXITY_API_KEY: process.env.PERPLEXITY_API_KEY,
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
  };
  delete process.env.OPENAI_API_KEY;
  delete process.env.PERPLEXITY_API_KEY;
  delete process.env.GEMINI_API_KEY;
  return snapshot;
}

/**
 * @description Restores the AI provider keys saved by captureAndClearAIEnv(), deleting any that
 *   were unset.
 * @param snapshot - The keys as captureAndClearAIEnv() returned them.
 */
export function restoreAIEnv(snapshot: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(snapshot)) {
    if (value !== undefined) {
      process.env[key] = value;
    } else {
      delete process.env[key];
    }
  }
}
