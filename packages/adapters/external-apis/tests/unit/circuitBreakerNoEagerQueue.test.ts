/**
 * @file circuitBreakerNoEagerQueue.test.ts
 * @description Pins the invariant that constructing an `ExternalApiCircuitBreaker`, directly or
 *              through the shared `createExternalApiCircuitBreaker` factory, opens no socket.
 *
 *              Every provider `apiClient` calls the breaker factory at module scope, so a socket
 *              the constructor opened would open on mere import, in a unit test that imports a
 *              module for one pure helper too. The fallback manager and its ioredis client are the
 *              real ones, and every socket the process connects goes through
 *              `Socket.prototype.connect`: calling it at all is the defect, whether or not a Redis
 *              host is reachable from the machine running the test.
 *
 * Tier 0: no external services needed.
 * @layer infrastructure
 */

import { describe, it, beforeEach, afterEach, vi } from "vitest";
import assert from "node:assert/strict";
import { Socket } from "node:net";
import client from "prom-client";

// A fresh real manager per breaker: the package's own factory answers one process-wide instance.
const { mockCreateFallbackManager } = vi.hoisted(() => ({ mockCreateFallbackManager: vi.fn() }));

vi.mock("@adapters/fallback-strategies", async (importActual) => {
  const actual = await importActual<typeof import("@adapters/fallback-strategies")>();
  mockCreateFallbackManager.mockImplementation(
    (redisUrl?: string) => new actual.FallbackManager(redisUrl)
  );
  return { ...actual, createFallbackManager: mockCreateFallbackManager };
});

const { ExternalApiCircuitBreaker } = await import("../../src/circuitBreaker.js");
const { createExternalApiCircuitBreaker } = await import("../../src/index.js");

/** A Redis URL that is syntactically valid and deliberately unreachable. */
const UNREACHABLE_REDIS_URL = "redis://127.0.0.1:1";

/** Fresh Prometheus registry per test so metric names never collide. */
function freshRegistry(): client.Registry {
  return new client.Registry();
}

/** The sockets connected once the ticks an ioredis client defers its connect to have run. */
async function socketsConnected(connect: { mock: { calls: unknown[] } }): Promise<number> {
  await new Promise((resolve) => setImmediate(resolve));
  return connect.mock.calls.length;
}

describe("ExternalApiCircuitBreaker — construction opens no socket", { concurrent: false }, () => {
  let previousRedisUrl: string | undefined;
  const connect = vi.spyOn(Socket.prototype, "connect");

  beforeEach(() => {
    previousRedisUrl = process.env.REDIS_URL;
    vi.clearAllMocks();
  });

  afterEach(() => {
    if (previousRedisUrl === undefined) {
      delete process.env.REDIS_URL;
    } else {
      process.env.REDIS_URL = previousRedisUrl;
    }
  });

  it("opens no socket when a Redis URL is passed explicitly", async () => {
    delete process.env.REDIS_URL;

    new ExternalApiCircuitBreaker(freshRegistry(), UNREACHABLE_REDIS_URL);

    assert.strictEqual(await socketsConnected(connect), 0, "the breaker must open no connection");
  });

  it("opens no socket when REDIS_URL is set in the environment", async () => {
    process.env.REDIS_URL = UNREACHABLE_REDIS_URL;

    new ExternalApiCircuitBreaker(freshRegistry());

    assert.strictEqual(
      await socketsConnected(connect),
      0,
      "an ambient REDIS_URL must not make the breaker connect either"
    );
  });

  it("opens no socket through the shared factory", async () => {
    process.env.REDIS_URL = UNREACHABLE_REDIS_URL;

    createExternalApiCircuitBreaker(freshRegistry(), UNREACHABLE_REDIS_URL);

    assert.strictEqual(
      await socketsConnected(connect),
      0,
      "the module-scope factory every provider apiClient calls must open nothing"
    );
  });

  it("still builds the fallback manager from the supplied Redis URL", () => {
    delete process.env.REDIS_URL;

    new ExternalApiCircuitBreaker(freshRegistry(), UNREACHABLE_REDIS_URL);

    assert.strictEqual(
      mockCreateFallbackManager.mock.calls.length,
      1,
      "the redisUrl parameter is still load-bearing for the fallback manager"
    );
    assert.deepStrictEqual(
      mockCreateFallbackManager.mock.calls[0],
      [UNREACHABLE_REDIS_URL],
      "the fallback manager must receive the URL the caller supplied"
    );
  });
});
