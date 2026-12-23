/**
 * @file Dead Letter Queue — mutation-killing tests (Part 1)
 *
 * Targets the exact boundaries a weaker assertion would let through:
 * ArithmeticOperator, ConditionalExpression
 *
 * Framework: vitest
 */

import { describe, it, beforeAll, afterAll, beforeEach, vi, expect } from "vitest";

// ── Mock infrastructure ──────────────────────────────────────────────────────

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

vi.mock("@adapters/queue-bullmq", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@adapters/queue-bullmq")>();
  return { ...actual };
});

let uuidCounter = 0;
vi.mock("node:crypto", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:crypto")>()),
  randomUUID: () => `mock-uuid-${++uuidCounter}`,
}));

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

// ── Import source ────────────────────────────────────────────────────────────

let createDeadLetterQueue: typeof import("../src/index.js").createDeadLetterQueue;
let resetDeadLetterQueue: typeof import("../src/index.js").resetDeadLetterQueue;

beforeAll(async () => {
  const mod = await import("../src/index.js");
  createDeadLetterQueue = mod.createDeadLetterQueue;
  resetDeadLetterQueue = mod.resetDeadLetterQueue;
});

afterAll(() => {
  resetDeadLetterQueue?.();
});

// ── Helpers ──────────────────────────────────────────────────────────────────

function makeDlq() {
  return createDeadLetterQueue({ redisUrl: "redis://localhost:6379" });
}

function getLastAddedData(): Record<string, unknown> {
  const last = queueAddCalls[queueAddCalls.length - 1] as {
    data: Record<string, unknown>;
  };
  return last.data;
}

// ─────────────────────────────────────────────────────────────────────────────
// ConditionalExpression — addFailedOperation metadata conditionals
// ─────────────────────────────────────────────────────────────────────────────

describe("addFailedOperation — metadata conditionals", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    queueAddCalls.length = 0;
    uuidCounter = 0;
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("includes fallbackError when provided", async () => {
    const dlq = makeDlq();
    const fbErr = new Error("fallback failed");
    fbErr.name = "FallbackError";
    await dlq.addFailedOperation("svc", "op", [{}], new Error("orig"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: true,
      fallbackError: fbErr,
    });
    const data = getLastAddedData() as {
      context: { fallbackError?: { name: string; message: string } };
    };
    expect(data.context.fallbackError).toBeDefined();
    expect(data.context.fallbackError!.name).toBe("FallbackError");
    expect(data.context.fallbackError!.message).toBe("fallback failed");
  });

  it("excludes fallbackError when not provided", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("orig"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
    });
    const data = getLastAddedData() as { context: { fallbackError?: unknown } };
    expect(data.context.fallbackError).toBeUndefined();
  });

  it("includes userId when provided", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: { userId: "user-42" },
    });
    expect((getLastAddedData() as { metadata: { userId?: string } }).metadata.userId).toBe(
      "user-42"
    );
  });

  it("excludes userId when not provided", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: {},
    });
    expect(
      (getLastAddedData() as { metadata: { userId?: string } }).metadata.userId
    ).toBeUndefined();
  });

  it("includes requestId when provided", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: { requestId: "req-99" },
    });
    expect((getLastAddedData() as { metadata: { requestId?: string } }).metadata.requestId).toBe(
      "req-99"
    );
  });

  it("excludes requestId when not provided", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: {},
    });
    expect(
      (getLastAddedData() as { metadata: { requestId?: string } }).metadata.requestId
    ).toBeUndefined();
  });

  it("defaults priority to 'normal'", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: {},
    });
    expect((getLastAddedData() as { metadata: { priority: string } }).metadata.priority).toBe(
      "normal"
    );
  });

  it("uses explicit priority 'critical'", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: { priority: "critical" },
    });
    expect((getLastAddedData() as { metadata: { priority: string } }).metadata.priority).toBe(
      "critical"
    );
  });

  it("defaults source to 'unknown'", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: {},
    });
    expect((getLastAddedData() as { metadata: { source: string } }).metadata.source).toBe(
      "unknown"
    );
  });

  it("uses explicit source", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
      metadata: { source: "webhook-handler" },
    });
    expect((getLastAddedData() as { metadata: { source: string } }).metadata.source).toBe(
      "webhook-handler"
    );
  });

  it("defaults all metadata when metadata object omitted", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
    });
    const md = (getLastAddedData() as { metadata: Record<string, unknown> }).metadata;
    expect(md.priority).toBe("normal");
    expect(md.source).toBe("unknown");
    expect(md.userId).toBeUndefined();
    expect(md.requestId).toBeUndefined();
  });
});
