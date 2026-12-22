/**
 * @file Dead Letter Queue — mutation-killing tests (Part 2)
 *
 * Targets the exact boundaries a weaker assertion would let through:
 * ObjectLiteral, BlockStatement, StringLiteral, BooleanLiteral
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
vi.mock("@observability/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@observability/logger")>();
  return {
    ...actual,
    createLogger: () => ({
      info: () => undefined,
      warn: () => undefined,
      error: () => undefined,
      debug: () => undefined,
    }),
  };
});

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

// ─────────────────────────────────────────────────────────────────────────────
// ObjectLiteral — exact structure of queue.add() calls
// ─────────────────────────────────────────────────────────────────────────────

describe("addFailedOperation — exact queue.add() structure", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    queueAddCalls.length = 0;
    uuidCounter = 0;
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("passes correct job name, full data shape, and options", async () => {
    const dlq = makeDlq();
    const originalError = new Error("connection timeout");
    originalError.name = "TimeoutError";

    await dlq.addFailedOperation("publishing", "publish-post", [{ postId: "p1" }], originalError, {
      retryCount: 3,
      firstAttempt: new Date("2024-06-01T00:00:00Z"),
      fallbackAttempted: true,
      metadata: { userId: "u1", requestId: "r1", priority: "high", source: "api" },
    });

    expect(queueAddCalls.length).toBe(1);
    const call = queueAddCalls[0] as {
      jobName: string;
      data: Record<string, unknown>;
      opts: { priority: number; delay: number; jobId: string };
    };

    expect(call.jobName).toBe("process-failed-operation");

    const data = call.data as {
      id: string;
      service: string;
      operation: string;
      args: unknown[];
      status: string;
      context: {
        originalError: { name: string; message: string };
        retryCount: number;
        fallbackAttempted: boolean;
      };
      metadata: { userId: string; requestId: string; priority: string; source: string };
    };
    expect(data.id).toBe("mock-uuid-1");
    expect(data.service).toBe("publishing");
    expect(data.operation).toBe("publish-post");
    expect(data.args).toEqual([{ postId: "p1" }]);
    expect(data.status).toBe("pending");
    expect(data.context.originalError.name).toBe("TimeoutError");
    expect(data.context.originalError.message).toBe("connection timeout");
    expect(data.context.retryCount).toBe(3);
    expect(data.context.fallbackAttempted).toBe(true);
    expect(data.metadata.userId).toBe("u1");
    expect(data.metadata.requestId).toBe("r1");
    expect(data.metadata.priority).toBe("high");
    expect(data.metadata.source).toBe("api");
    expect(call.opts.priority).toBe(75);
    expect(call.opts.delay).toBe(30000);
    expect(call.opts.jobId).toBe("mock-uuid-1");
  });

  it("sets correct initial delay per priority level", async () => {
    const dlq = makeDlq();
    const expected: Record<string, number> = {
      critical: 0,
      high: 30000,
      normal: 300000,
      low: 900000,
    };
    for (const [priority, expectedDelay] of Object.entries(expected)) {
      queueAddCalls.length = 0;
      await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
        retryCount: 0,
        firstAttempt: new Date(),
        fallbackAttempted: false,
        metadata: { priority: priority as "critical" | "high" | "normal" | "low" },
      });
      const call = queueAddCalls[0] as { opts: { delay: number } };
      expect(call.opts.delay).toBe(expectedDelay);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// BlockStatement — error paths
// ─────────────────────────────────────────────────────────────────────────────

describe("addFailedOperation — error path", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    queueAddCalls.length = 0;
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("returns err('QUEUE_ERROR') when queue.add throws", async () => {
    const dlq = makeDlq();
    const q = (dlq as unknown as { queue: { add: (...a: unknown[]) => Promise<unknown> } }).queue;
    const origAdd = q.add.bind(q);
    q.add = async () => {
      throw new Error("Redis connection refused");
    };

    const result = await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toBe("QUEUE_ERROR");
    }
    q.add = origAdd;
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// StringLiteral — exact Result error values and status strings
// ─────────────────────────────────────────────────────────────────────────────

describe("StringLiteral — exact Result error values", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    queueAddCalls.length = 0;
    vi.clearAllMocks();
  });

  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("addFailedOperation success returns ok with the uuid", async () => {
    uuidCounter = 0;
    const dlq = makeDlq();
    const result = await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toBe("mock-uuid-1");
    }
  });

  it("addFailedOperation sets status to exactly 'pending'", async () => {
    const dlq = makeDlq();
    await dlq.addFailedOperation("svc", "op", [{}], new Error("e"), {
      retryCount: 0,
      firstAttempt: new Date(),
      fallbackAttempted: false,
    });
    const call = queueAddCalls[queueAddCalls.length - 1] as { data: { status: string } };
    expect(call.data.status).toBe("pending");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getQueueStats
// ─────────────────────────────────────────────────────────────────────────────

describe("getQueueStats()", { concurrent: false }, () => {
  beforeEach(() => {
    resetDeadLetterQueue();
    vi.clearAllMocks();
  });
  afterAll(() => {
    resetDeadLetterQueue();
  });

  it("returns correct shape with zero-length arrays", async () => {
    const dlq = makeDlq();
    expect(await dlq.getQueueStats()).toEqual({
      waiting: 0,
      active: 0,
      completed: 0,
      failed: 0,
      delayed: 0,
    });
  });
});
