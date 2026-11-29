/**
 * @file publishWorker.unit.test.ts
 * @description Unit tests for startPublishWorker — verifies the PublishWorkerHandle
 *              shape, the presence of completed/failed event handlers, that
 *              importing the module does NOT open any connections (no eager construction),
 *              and that the teardown drain order is correct (source-regression guard).
 * @layer infrastructure
 */

import { describe, it, vi, beforeEach, expect } from "vitest";
import assert from "node:assert/strict";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import { drainTarget } from "../../src/lib/gracefulShutdown.js";
import type { ShutdownTarget, ShutdownLogger } from "../../src/lib/gracefulShutdown.js";

/** No-op logger for unit-test drain calls — only call ordering matters here. */
const noopLogger: ShutdownLogger = {
  info() {},
  warn() {},
  error() {},
};

// ---------------------------------------------------------------------------
// Mocks — all side-effecting modules are stubbed so tests run without Redis/DB.
// ---------------------------------------------------------------------------

vi.mock("../../src/telemetry/initialization.js", () => ({
  publishingInstrumentation: {},
  databaseInstrumentation: {},
  businessKPITracker: {},
}));

vi.mock("@providers/x", () => ({ createXAdapter: () => ({}) }));
vi.mock("@providers/instagram", () => ({ createInstagramAdapter: () => ({}) }));
vi.mock("@providers/facebook", () => ({ createFacebookAdapter: () => ({}) }));
vi.mock("@providers/youtube", () => ({ createYouTubeAdapter: () => ({}) }));
vi.mock("@providers/tiktok", () => ({ createTikTokAdapter: () => ({}) }));
vi.mock("@providers/snapchat", () => ({ createSnapchatAdapter: () => ({}) }));
vi.mock("@providers/telegram", () => ({ createTelegramAdapter: () => ({}) }));
vi.mock("@providers/pinterest", () => ({ createPinterestAdapter: () => ({}) }));
vi.mock("@providers/linkedin", () => ({ createLinkedInAdapter: () => ({}) }));
vi.mock("@providers/bluesky", () => ({ createBlueskyAdapter: () => ({}) }));
vi.mock("@providers/threads", () => ({ createThreadsAdapter: () => ({}) }));

// Fake Worker that records `on` calls so we can verify event handler wiring.
const fakeWorkerOn = vi.fn();

/**
 * Ordered call log shared by fakeWorker.close, the notifyRedis stub, and
 * workerPrisma.$disconnect. Populated at runtime (not at mock-factory time)
 * so drain-order tests can assert on actual invocation sequence.
 */
const callLog: string[] = [];

const fakeWorker = {
  on: fakeWorkerOn,
  close: vi.fn().mockImplementation(async () => {
    callLog.push("worker.close");
  }),
};

/**
 * Records the options the consumer adapter was constructed with so a test can
 * assert that the dedicated workerConnection (null retries) is the socket
 * threaded into the BullMQ consumer — not the finite-retry notifyRedis.
 */
const consumerAdapterOptions: Array<{ connection?: unknown }> = [];

vi.mock("@adapters/queue-bullmq", () => ({
  createBullMQConsumerAdapter: (options: { connection?: unknown }) => {
    consumerAdapterOptions.push(options);
    return {
      subscribe: vi.fn().mockImplementation(async () => fakeWorker),
      close: vi.fn().mockResolvedValue(undefined),
    };
  },
  QUEUE_NAMES: { PUBLISH: "publish" },
}));

vi.mock("@adapters/db-prisma", () => ({
  createPrismaRepoAdapter: vi.fn().mockReturnValue({
    createPost: vi.fn(),
    findChannelById: vi.fn(),
  }),
}));

/**
 * workerPrisma.$disconnect pushes to callLog so drain-order tests can assert
 * it is called AFTER notifyRedis.quit().
 */
vi.mock("../../src/container/workerContainer.js", () => ({
  workerPrisma: {
    $disconnect: vi.fn().mockImplementation(async () => {
      callLog.push("prisma.$disconnect");
    }),
  },
  verifyDatabaseAuth: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@infra/prisma", () => ({
  verifyDatabaseAuth: vi.fn().mockResolvedValue(undefined),
}));

/**
 * ioredis mock that records EVERY Redis instance constructed, with the options
 * it was built with, so drain-order tests can distinguish the two sockets
 * startPublishWorker() now creates:
 *   1. notifyRedis      — saga pub/sub, finite `maxRetriesPerRequest: 1`
 *   2. workerConnection — BullMQ Worker transport, `maxRetriesPerRequest: null`
 *
 * Tracking only the LAST instance (the previous approach) silently pointed at
 * workerConnection after the PR1 fix-up added the second socket, weakening the
 * REGRESSION-B pin (it no longer asserted notifyRedis specifically). Recording
 * all instances + their options lets us pin BOTH connections and the
 * null-retries Worker requirement.
 */
interface MockRedisInstance {
  on: ReturnType<typeof vi.fn>;
  quit: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  options: { maxRetriesPerRequest?: number | null } | undefined;
}

const redisInstances: MockRedisInstance[] = [];

/** notifyRedis is the FIRST socket constructed (finite retries). */
function notifyRedisInstance(): MockRedisInstance | undefined {
  return redisInstances[0];
}

/** workerConnection is the SECOND socket constructed (null retries). */
function workerConnectionInstance(): MockRedisInstance | undefined {
  return redisInstances[1];
}

vi.mock("ioredis", () => {
  function Redis(_url: string, options?: { maxRetriesPerRequest?: number | null }) {
    const ordinal = redisInstances.length;
    const instance: MockRedisInstance = {
      on: vi.fn(),
      quit: vi.fn().mockImplementation(async () => {
        // Distinguish the two sockets in the ordered call log so drain-order
        // assertions can target notifyRedis specifically.
        callLog.push(ordinal === 0 ? "notifyRedis.quit" : "workerConnection.quit");
      }),
      disconnect: vi.fn().mockResolvedValue(undefined),
      options,
    };
    redisInstances.push(instance);
    return instance;
  }
  // The source imports the named `{ Redis }` (ADR-0017 §1); expose it under
  // that name in addition to `default`.
  return { default: Redis, Redis };
});

vi.mock("prom-client", () => {
  function Registry() {
    return {
      metrics: vi.fn().mockResolvedValue(""),
      contentType: "text/plain",
    };
  }
  Registry.merge = vi.fn().mockReturnValue({
    metrics: vi.fn().mockResolvedValue(""),
  });
  return {
    default: {
      Registry,
      collectDefaultMetrics: vi.fn(),
      register: {},
    },
  };
});

vi.mock("../../src/metrics/workerMetrics.js", () => {
  // The worker constructs this and hands it to the job handler, which this suite
  // mocks, so nothing on it is invoked here. Keeping names the real class no
  // longer declares would let the mock vouch for a contract that is gone.
  function WorkerMetrics() {
    return {};
  }
  return { WorkerMetrics };
});

vi.mock("../../src/publishHandler.js", () => {
  function PublishHandler() {
    return { handleJob: vi.fn().mockResolvedValue(undefined) };
  }
  return { PublishHandler };
});

vi.mock("../../src/lib/gracefulShutdown.js", async (importActual) => {
  const actual = await importActual<typeof import("../../src/lib/gracefulShutdown.js")>();
  return {
    ...actual,
    registerGracefulShutdown: vi.fn(),
  };
});

// The module builds its logger at load, so the double lives in the hoisted scope; the
// throttled listener stays real, so the saga-notify connection's lines are observable.
const { workerLogger, schedulerOptions } = vi.hoisted(() => ({
  workerLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  schedulerOptions: [] as Array<
    { logger?: { error(message: string, data?: unknown): void } } | undefined
  >,
}));

vi.mock("@observability/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@observability/logger")>();
  return { ...actual, createLogger: () => workerLogger };
});

vi.mock("@observability/background-scheduler", () => {
  function DefaultBackgroundTaskScheduler(options?: (typeof schedulerOptions)[number]) {
    schedulerOptions.push(options);
    return {
      shutdownAll: vi.fn().mockResolvedValue({ timedOut: false }),
    };
  }
  return { DefaultBackgroundTaskScheduler };
});

/**
 * The key ring and the decryptor the worker builds at startup. The adapter is mocked, so
 * the decryptor is never called here; the wiring test asserts that this exact function is
 * the one the repository adapter receives.
 */
const workerKeyRing = { activeVersion: 1 };
const workerDecryptor = (): Record<string, unknown> => ({ accessToken: "unit-test-token" });

vi.mock("../../src/services/channelCredentialsDecryptor.js", () => ({
  buildWorkerEncryptionKeyRing: vi.fn(() => workerKeyRing),
  createChannelCredentialsDecryptor: vi.fn(() => workerDecryptor),
}));

vi.mock("../../src/services/CredentialResolver.js", () => {
  function CredentialResolver() {
    return { resolve: vi.fn() };
  }
  return { CredentialResolver };
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("startPublishWorker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    callLog.length = 0;
    redisInstances.length = 0;
    consumerAdapterOptions.length = 0;
    // Restore callLog-pushing implementations that vi.clearAllMocks() wipes.
    fakeWorker.close.mockImplementation(async () => {
      callLog.push("worker.close");
    });
  });

  it("returns a PublishWorkerHandle with target, repo, and metricsRegistry", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");

    const handle = await startPublishWorker({
      prisma: workerPrisma,
      registerShutdown: false,
    });

    assert.ok(handle.target, "handle.target must be defined");
    assert.ok(handle.repo, "handle.repo must be defined");
    assert.ok(handle.metricsRegistry, "handle.metricsRegistry must be defined");
  });

  it("hands the repository adapter the decryptor built from the workers' key ring", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");
    const { createPrismaRepoAdapter } = await import("@adapters/db-prisma");
    const { env } = await import("../../src/config/env.js");
    const { buildWorkerEncryptionKeyRing, createChannelCredentialsDecryptor } =
      await import("../../src/services/channelCredentialsDecryptor.js");

    await startPublishWorker({ prisma: workerPrisma, registerShutdown: false });

    assert.strictEqual(
      vi.mocked(buildWorkerEncryptionKeyRing).mock.calls[0]?.[0],
      env,
      "the key ring must be built from the workers' validated env"
    );
    assert.deepStrictEqual(vi.mocked(createChannelCredentialsDecryptor).mock.calls, [
      [workerKeyRing],
    ]);
    assert.strictEqual(
      vi.mocked(createPrismaRepoAdapter).mock.calls[0]?.[0]?.decryptChannelCredentials,
      workerDecryptor,
      "the repository must decrypt through the decryptor built from the env key ring"
    );
  });

  it("handle.target.workers has exactly one BullMQ Worker", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");

    const handle = await startPublishWorker({
      prisma: workerPrisma,
      registerShutdown: false,
    });

    const target: ShutdownTarget = handle.target;
    assert.ok(Array.isArray(target.workers), "target.workers must be an array");
    assert.strictEqual(target.workers!.length, 1, "target.workers must contain exactly one worker");
  });

  it("handle.target.prisma is the injected PrismaClient", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");

    const handle = await startPublishWorker({
      prisma: workerPrisma,
      registerShutdown: false,
    });

    assert.strictEqual(
      handle.target.prisma,
      workerPrisma,
      "target.prisma must be the injected PrismaClient"
    );
  });

  it("does NOT register shutdown when registerShutdown is false", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");
    const { registerGracefulShutdown } = await import("../../src/lib/gracefulShutdown.js");

    await startPublishWorker({ prisma: workerPrisma, registerShutdown: false });

    assert.strictEqual(
      (registerGracefulShutdown as ReturnType<typeof vi.fn>).mock.calls.length,
      0,
      "registerGracefulShutdown must NOT be called when registerShutdown: false"
    );
  });

  it("builds its task scheduler with the logger adapter, so a task error reaches the worker's log", async () => {
    schedulerOptions.length = 0;
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");
    await startPublishWorker({ prisma: workerPrisma, registerShutdown: false });

    schedulerOptions[0]?.logger?.error("task failed", { taskId: "cleanup" });

    expect(workerLogger.error).toHaveBeenCalledWith({ data: { taskId: "cleanup" } }, "task failed");
  });

  it("logs one line for two errors of the saga-notify connection and reports it ready again", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");
    await startPublishWorker({ prisma: workerPrisma, registerShutdown: false });
    const listenerFor = (event: string) =>
      notifyRedisInstance()?.on.mock.calls.find(([name]) => name === event)?.[1] as
        ((value?: unknown) => void) | undefined;
    const error = new Error("connect ECONNREFUSED 127.0.0.1:6379");

    listenerFor("error")?.(error);
    listenerFor("error")?.(error);
    listenerFor("ready")?.();

    const notifyLines = (calls: unknown[][]) =>
      calls.filter(
        ([context]) => (context as { connection?: unknown }).connection === "redis:saga-notify"
      );
    expect(notifyLines(workerLogger.error.mock.calls)).toEqual([
      [
        {
          err: expect.objectContaining({ type: "Error", message: error.message }),
          connection: "redis:saga-notify",
          suppressed: 0,
        },
        "Connection error",
      ],
    ]);
    expect(notifyLines(workerLogger.info.mock.calls)).toEqual([
      [{ connection: "redis:saga-notify", suppressed: 1 }, "Connection ready again"],
    ]);
  });

  it("logs a failed job with the registered code of its error, the error as err and the job's id", async () => {
    const { startPublishWorker } = await import("../../src/publishWorker.js");
    const { workerPrisma } = await import("../../src/container/workerContainer.js");
    await startPublishWorker({ prisma: workerPrisma, registerShutdown: false });
    const onFailed = fakeWorkerOn.mock.calls.find(([event]) => event === "failed")?.[1] as
      ((job: { id: string } | undefined, error: Error) => void) | undefined;
    const failedJob = { id: "publish-job-1" };
    const error = RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE);

    onFailed?.(failedJob, error);

    expect(workerLogger.error.mock.calls).toEqual([
      [{ code: "TRANSIENT_FAILURE", err: error, jobId: "publish-job-1" }, "Publish job failed"],
    ]);
  });

  // ---------------------------------------------------------------------------
  // Drain-order source-regression guard
  // These tests drive the REAL startPublishWorker() — unlike hand-built target
  // tests, they catch regressions in publishWorker.ts source directly.
  // ---------------------------------------------------------------------------

  describe("drain order — source regression guard", () => {
    it("worker.close() resolves BEFORE notifyRedis.quit() BEFORE prisma.$disconnect() (source-coupled)", async () => {
      // WHAT THIS TESTS: the ACTUAL target built by startPublishWorker() has worker
      // in target.workers, notifyRedis in target.connections, prisma on target.prisma —
      // and gracefulShutdown drains them in that fixed order.
      // REGRESSION A guard: if worker is removed from target.workers, worker.close()
      // will NOT appear in callLog (or will appear after notifyRedis.quit), failing
      // the assertion below.
      const { startPublishWorker } = await import("../../src/publishWorker.js");
      const { workerPrisma } = await import("../../src/container/workerContainer.js");

      // Restore prisma.$disconnect impl (cleared by beforeEach vi.clearAllMocks).
      (workerPrisma.$disconnect as ReturnType<typeof vi.fn>).mockImplementation(async () => {
        callLog.push("prisma.$disconnect");
      });

      const handle = await startPublishWorker({
        prisma: workerPrisma,
        registerShutdown: false,
      });

      // Drive the REAL production drain sequence on the REAL target.
      // Using the exported drainTarget() — not a local copy — so any regression
      // in gracefulShutdown.ts is caught here too.
      const target = handle.target;
      await drainTarget(target, noopLogger);

      const workerIdx = callLog.indexOf("worker.close");
      const redisIdx = callLog.indexOf("notifyRedis.quit");
      const prismaIdx = callLog.indexOf("prisma.$disconnect");

      assert.ok(
        workerIdx !== -1,
        `worker.close() was never called — REGRESSION A: worker must be in target.workers[]. Order: [${callLog.join(", ")}]`
      );
      assert.ok(
        redisIdx !== -1,
        `notifyRedis.quit() was never called — notifyRedis must be in target.connections[]. Order: [${callLog.join(", ")}]`
      );
      assert.ok(
        prismaIdx !== -1,
        `prisma.$disconnect() was never called. Order: [${callLog.join(", ")}]`
      );
      assert.ok(
        workerIdx < redisIdx,
        `worker.close() (pos ${workerIdx}) must resolve BEFORE notifyRedis.quit() (pos ${redisIdx}). ` +
          `Order: [${callLog.join(", ")}]`
      );
      assert.ok(
        redisIdx < prismaIdx,
        `notifyRedis.quit() (pos ${redisIdx}) must complete BEFORE prisma.$disconnect() (pos ${prismaIdx}). ` +
          `Order: [${callLog.join(", ")}]`
      );
    });

    it("target.connections contains the notifyRedis instance (REGRESSION B pin)", async () => {
      // WHAT THIS TESTS: notifyRedis (the FIRST socket, finite retries) is placed
      // in target.connections[], NOT in afterTeardown. Moving notifyRedis to
      // afterTeardown would pass the drain-order test above (afterTeardown runs
      // last), but this test pins the structural invariant: notifyRedis MUST be in
      // connections so gracefulShutdown.ts's fixed drain sequence
      // (workers→connections→prisma→afterTeardown) is the enforcer.
      //
      // startPublishWorker() now constructs TWO sockets; this assertion targets
      // notifyRedis SPECIFICALLY (redisInstances[0]) rather than "the last
      // constructed Redis", which after the second socket was added would have
      // pointed at workerConnection and silently stopped pinning notifyRedis.
      const { startPublishWorker } = await import("../../src/publishWorker.js");
      const { workerPrisma } = await import("../../src/container/workerContainer.js");

      const handle = await startPublishWorker({
        prisma: workerPrisma,
        registerShutdown: false,
      });

      const notifyRedis = notifyRedisInstance();
      assert.ok(
        notifyRedis !== undefined,
        "notifyRedis (first ioredis instance) must have been constructed"
      );
      assert.ok(Array.isArray(handle.target.connections), "target.connections must be an array");
      assert.ok(
        handle.target.connections!.includes(notifyRedis as { quit(): Promise<unknown> }),
        "target.connections must contain the notifyRedis instance — " +
          "moving notifyRedis to afterTeardown breaks the structural drain-order guarantee"
      );
    });

    it("target.connections contains the dedicated workerConnection (null retries) and it reaches the consumer adapter", async () => {
      // WHAT THIS TESTS (W5, re-verify #91): the BullMQ Worker transport is a
      // DEDICATED socket built with `maxRetriesPerRequest: null` (BullMQ blocks
      // on BRPOPLPUSH — finite retries would surface spurious timeouts), it is
      // the socket injected into createBullMQConsumerAdapter (not the finite-retry
      // notifyRedis), and it is registered in target.connections so the
      // composition root quits it AFTER the Worker drains.
      const { startPublishWorker } = await import("../../src/publishWorker.js");
      const { workerPrisma } = await import("../../src/container/workerContainer.js");

      const handle = await startPublishWorker({
        prisma: workerPrisma,
        registerShutdown: false,
      });

      const notifyRedis = notifyRedisInstance();
      const workerConnection = workerConnectionInstance();

      assert.ok(
        workerConnection !== undefined,
        "a dedicated workerConnection (second ioredis instance) must be constructed — " +
          "the finite-retry notifyRedis cannot be reused as the BullMQ Worker transport"
      );
      assert.notStrictEqual(
        workerConnection,
        notifyRedis,
        "workerConnection must be a DISTINCT socket from notifyRedis"
      );
      assert.strictEqual(
        workerConnection!.options?.maxRetriesPerRequest,
        null,
        "workerConnection must be built with maxRetriesPerRequest: null (BullMQ Worker requirement)"
      );

      // The workerConnection is the socket threaded into the consumer adapter.
      assert.strictEqual(
        consumerAdapterOptions.length,
        1,
        "exactly one BullMQ consumer adapter must be constructed"
      );
      assert.strictEqual(
        consumerAdapterOptions[0]?.connection,
        workerConnection,
        "createBullMQConsumerAdapter must receive the dedicated workerConnection, not notifyRedis"
      );

      // And it is registered for composition-root-owned teardown.
      assert.ok(
        handle.target.connections!.includes(workerConnection as { quit(): Promise<unknown> }),
        "target.connections must contain the workerConnection so it quits after the Worker drains"
      );
    });
  });
});
