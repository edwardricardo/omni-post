/**
 * @file connectionHonesty.test.ts
 * @description Pins the manager's obligations for the case where a composition root DOES build
 *              it, so the connection it owns is observable instead of silent.
 *
 *              The invariant: the `Queue` carries an `error` listener. BullMQ's `QueueBase`
 *                 re-emits every connection error on itself; with no listener, Node's EventEmitter
 *                 throws `ERR_UNHANDLED_ERROR`, BullMQ's own `emit` override swallows it and falls
 *                 through to `console.error`. Under Vitest that raw console write is buffered over
 *                 the worker RPC, and a short-lived test file can tear the channel down mid-flush.
 *                 A registered listener keeps the error on the structured logger.
 *
 * Tier 0: bullmq, ioredis, the id generator and the logger are all mocked; no Redis is contacted.
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect, vi } from "vitest";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";

/** One constructed BullMQ object, captured so the test can inspect it from outside. */
interface RecordedBullmqObject {
  name: string;
  opts: Record<string, unknown>;
  emitter: EventEmitter;
}

const queueInstances: RecordedBullmqObject[] = [];

// ── Mock ioredis — never connects, records nothing ───────────────────────────

const redisStub = {
  on: () => redisStub,
  quit: async () => "OK",
  disconnect: () => undefined,
};

class MockRedis {
  constructor() {
    return redisStub as unknown as MockRedis;
  }
}

vi.mock("ioredis", () => ({ default: MockRedis, Redis: MockRedis }));

// ── Mock bullmq — every constructed object is recorded with its options ──────

/**
 * Builds a recording constructor for one BullMQ class. Each instance delegates
 * `on`/`emit` to its own `EventEmitter` so the test can count listeners and fire
 * events exactly as BullMQ would.
 */
function recordingBullmqClass(bucket: RecordedBullmqObject[]) {
  return class {
    readonly name: string;
    readonly emitter = new EventEmitter();

    constructor(name: string, opts: Record<string, unknown> = {}) {
      this.name = name;
      bucket.push({ name, opts, emitter: this.emitter });
    }

    on(event: string, listener: (...args: unknown[]) => void): this {
      this.emitter.on(event, listener);
      return this;
    }

    emit(event: string, ...args: unknown[]): boolean {
      return this.emitter.emit(event, ...args);
    }
  };
}

vi.mock("bullmq", () => ({
  Queue: recordingBullmqClass(queueInstances),
}));

vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomUUID: () => "mock-uuid",
}));

// ── Mock the shared logger factory so routed errors are observable ───────────

const loggerError = vi.fn();
const loggerWarn = vi.fn();
const loggerInfo = vi.fn();

vi.mock("@observability/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@observability/logger")>();
  return {
    ...actual,
    createLogger: () => ({
      info: loggerInfo,
      warn: loggerWarn,
      error: loggerError,
      debug: vi.fn(),
    }),
  };
});

const { DeadLetterQueueManager } = await import("../src/index.js");

/** A Redis URL that is syntactically valid and deliberately unreachable. */
const UNREACHABLE_REDIS_URL = "redis://127.0.0.1:1";

function buildManager() {
  return new DeadLetterQueueManager({
    redisUrl: UNREACHABLE_REDIS_URL,
    queueName: "test-dlq",
  });
}

describe("DeadLetterQueueManager — connection honesty", { concurrent: false }, () => {
  beforeEach(() => {
    queueInstances.length = 0;
    vi.clearAllMocks();
  });

  it("registers an error listener on the Queue", () => {
    buildManager();

    const queue = queueInstances[0];
    assert.ok(queue, "a Queue must have been constructed");
    assert.ok(
      queue.emitter.listenerCount("error") >= 1,
      "without an error listener BullMQ falls through to console.error"
    );
  });

  it("routes a Queue error to the logger instead of throwing", () => {
    buildManager();

    const queue = queueInstances[0];
    assert.ok(queue, "a Queue must have been constructed");

    assert.doesNotThrow(() => {
      queue.emitter.emit("error", new Error("connect ECONNREFUSED 127.0.0.1:1"));
    }, "an unlistened error event throws ERR_UNHANDLED_ERROR");

    expect(loggerError).toHaveBeenCalled();
  });
});
