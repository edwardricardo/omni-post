/**
 * @file Dead Letter Queue — unit tests
 *
 * Tier 0: No Redis, no BullMQ connectivity.
 * All external dependencies are mocked via vi.mock() before importing
 * the source module.
 *
 * Framework: vitest
 */

import { describe, it, beforeAll, afterAll, beforeEach, vi, expect } from "vitest";
import assert from "node:assert/strict";

// ── Mock infrastructure modules BEFORE importing the source ──────────────────

// Stub ioredis — constructor returns an object with .on() and .quit()
const redisStub = {
  on: () => redisStub,
  quit: async () => "OK",
  disconnect: () => undefined,
};

// ioredis exposes Redis both as the default export and as a named export.
// The source imports the named `{ Redis }` (ADR-0017 §1), so the mock MUST
// return it under that name too — not only `default`.
class MockRedis {
  constructor() {
    return redisStub as unknown as MockRedis;
  }
}

vi.mock("ioredis", () => ({
  default: MockRedis,
  Redis: MockRedis,
}));

// Stub bullmq — Queue
const queueAddCalls: unknown[] = [];

vi.mock("bullmq", () => ({
  Queue: class MockQueue {
    name: string;
    constructor(name: string) {
      this.name = name;
    }
    on() {
      return this;
    }
    async add(_jobName: string, data: unknown, opts?: { jobId?: string; priority?: number }) {
      queueAddCalls.push({ jobName: _jobName, data, opts });
      return { id: opts?.jobId ?? "mock-job-id", data };
    }
    async getWaiting() {
      return [];
    }
    async getActive() {
      return [];
    }
    async getCompleted() {
      return [];
    }
    async getFailed() {
      return [];
    }
    async getDelayed() {
      return [];
    }
  },
}));

// Use real QUEUE_NAMES + any future exports — the package has zero side effects
// at import time, so importOriginal is safe and prevents drift when keys are added.
vi.mock("@adapters/queue-bullmq", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@adapters/queue-bullmq")>();
  return { ...actual };
});

// Deterministic ids: randomUUID answers a counter
let uuidCounter = 0;
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomUUID: () => `mock-uuid-${++uuidCounter}`,
}));

// Stub pino
// The unit logs through `createLogger` from @observability/logger. Mocking `pino` instead
// would only intercept that package's transitive dependency, which is a coincidence rather
// than a contract.
vi.mock("@observability/logger", () => ({
  createLogger: () => ({
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
    debug: () => undefined,
  }),
}));

// ── Now import the source (mocks are in place) ──────────────────────────────

let createDeadLetterQueue: typeof import("../src/index.js").createDeadLetterQueue;
let getDeadLetterQueue: typeof import("../src/index.js").getDeadLetterQueue;
let resetDeadLetterQueue: typeof import("../src/index.js").resetDeadLetterQueue;

beforeAll(async () => {
  const mod = await import("../src/index.js");
  createDeadLetterQueue = mod.createDeadLetterQueue;
  getDeadLetterQueue = mod.getDeadLetterQueue;
  resetDeadLetterQueue = mod.resetDeadLetterQueue;
});

afterAll(() => {
  // Ensure the singleton is cleared so other tests start clean
  resetDeadLetterQueue?.();
});

// ─────────────────────────────────────────────────────────────────────────────
// Factory / Singleton tests
// ─────────────────────────────────────────────────────────────────────────────

describe("createDeadLetterQueue()", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("is idempotent — returns the SAME instance on repeated calls", () => {
    const dlq1 = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });
    const dlq2 = createDeadLetterQueue({ redisUrl: "redis://other-host:6379" });
    expect(dlq1).toBe(dlq2);
  });
});

describe("getDeadLetterQueue()", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("returns null when no manager has been created yet", () => {
    expect(getDeadLetterQueue()).toBe(null);
  });

  it("returns the manager after createDeadLetterQueue() is called", () => {
    const created = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });
    const retrieved = getDeadLetterQueue();
    expect(retrieved).toBe(created);
  });
});

describe("resetDeadLetterQueue()", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    vi.clearAllMocks();
  });

  it("resets the singleton so getDeadLetterQueue() returns null", () => {
    createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });
    assert.ok(getDeadLetterQueue() !== null, "should have a manager before reset");
    resetDeadLetterQueue();
    expect(getDeadLetterQueue()).toBe(null);
  });

  it("allows a new instance to be created after reset", () => {
    const first = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });
    resetDeadLetterQueue();
    const second = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });
    expect(first).not.toBe(second);
  });

  it("is safe to call multiple times", () => {
    resetDeadLetterQueue();
    resetDeadLetterQueue();
    expect(getDeadLetterQueue()).toBe(null);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Default configuration values
// ─────────────────────────────────────────────────────────────────────────────

describe("DeadLetterQueueManager — default config", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("applies correct default values when only redisUrl is provided", () => {
    const dlq = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });

    // Access internal config via type assertion
    const config = (dlq as unknown as { config: Record<string, unknown> }).config;
    expect(config.queueName).toBe("dead-letter-queue");
    expect(config.maxRetentionDays).toBe(30);
    expect(config.batchSize).toBe(10);
  });

  it("allows overriding default values", () => {
    const dlq = createDeadLetterQueue({
      redisUrl: "redis://localhost:6379",
      queueName: "custom-dlq",
      maxRetentionDays: 7,
      batchSize: 25,
    });

    const config = (dlq as unknown as { config: Record<string, unknown> }).config;
    expect(config.queueName).toBe("custom-dlq");
    expect(config.maxRetentionDays).toBe(7);
    expect(config.batchSize).toBe(25);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// Priority ordering
// ─────────────────────────────────────────────────────────────────────────────

describe("Priority ordering", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    queueAddCalls.length = 0;
    uuidCounter = 0;
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("assigns correct priority scores (critical > high > normal > low)", async () => {
    const dlq = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });

    const priorities = ["critical", "high", "normal", "low"] as const;
    const expectedScores: Record<string, number> = {
      critical: 100,
      high: 75,
      normal: 50,
      low: 25,
    };

    for (const priority of priorities) {
      queueAddCalls.length = 0;
      await dlq.addFailedOperation("test-service", "test-op", [{}], new Error("test error"), {
        retryCount: 0,
        firstAttempt: new Date(),
        fallbackAttempted: false,
        metadata: { priority, source: "test" },
      });

      expect(queueAddCalls.length >= 1).toBeTruthy();
      const addCall = queueAddCalls[queueAddCalls.length - 1] as {
        opts: { priority: number };
      };
      expect(addCall.opts.priority).toBe(expectedScores[priority]);
    }
  });

  it("assigns higher initial delay for lower priorities", () => {
    const dlq = createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });

    // Access the private calculateInitialDelay method
    const calcDelay = (
      dlq as unknown as { calculateInitialDelay: (p: string) => number }
    ).calculateInitialDelay.bind(dlq);

    const criticalDelay = calcDelay("critical");
    const highDelay = calcDelay("high");
    const normalDelay = calcDelay("normal");
    const lowDelay = calcDelay("low");

    expect(criticalDelay).toBe(0);
    expect(highDelay).toBe(30000);
    expect(normalDelay).toBe(300000);
    expect(lowDelay).toBe(900000);

    expect(criticalDelay < highDelay).toBeTruthy();
    expect(highDelay < normalDelay).toBeTruthy();
    expect(normalDelay < lowDelay).toBeTruthy();
  });
});
