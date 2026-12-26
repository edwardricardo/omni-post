/**
 * @file sagaExecution.terminal-guard.test.ts
 * @description Two compliance invariants for the saga manager:
 *   - the key a publication is enqueued under follows from its post and channel alone.
 *   - `executeSaga` must reject sagas already in a terminal state.
 * @layer infrastructure
 */
import { describe, it, beforeEach, afterEach, expect } from "vitest";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";
import type { QueueJob } from "@ports/core";
import {
  TEST_ACCOUNT_ID,
  awaitSagaEnded,
  createMockRedis,
  createMockEventService,
  createSimpleSagaDefinition,
  SuccessfulStep,
  FailingStep,
  sagaRowWrites,
} from "./sagaManager.test-helpers.js";
import {
  TEST_CHANNEL_IDS,
  TEST_EXISTING_DRAFT_POST_ID,
  awaitEverySagaParked,
  buildIntegration,
  makeStartRequest,
  passthroughReply,
  queueOf,
} from "./sagaIntegration.helpers.js";
import { SagaManagerImpl } from "../../src/saga/SagaManager.js";

const scheduler = new NoopBackgroundTaskScheduler();

/**
 * Extended mock Prisma that includes sagaInstance model methods
 * needed by persistSagaInstance, loadActiveSagas, and loadSagaInstance. The
 * writes are the shared compare-and-swap model, so this double refuses a write
 * over a terminal row exactly as the database does.
 */
function createMockPrismaWithSagaInstance() {
  const store = new Map<string, Record<string, unknown>>();

  type Tx = ReturnType<typeof build>;
  function build() {
    const tx = {
      $queryRaw: async () => [{ result: 1 }],
      $executeRaw: async () => 1,
      $transaction: async <T>(fn: (innerTx: Tx) => Promise<T>) => fn(tx),
      sagaInstance: {
        ...sagaRowWrites(store),
        // The boot load counts the rows it pages, and the COMPENSATING ones apart; without
        // this every boot here ended in a caught load failure.
        count: async (args?: { where?: { status?: string | { in?: string[] } } }) => {
          const status = args?.where?.status;
          const wanted = typeof status === "string" ? [status] : status?.in;
          return Array.from(store.values()).filter(
            (row) => wanted === undefined || wanted.includes(String(row.status))
          ).length;
        },
        findMany: async () => {
          return Array.from(store.values());
        },
        findUnique: async (args: { where: { id: string } }) => {
          return store.get(args.where.id) ?? null;
        },
      },
    };
    return tx;
  }
  return build();
}

describe("V5: Terminal State Guard", () => {
  let manager: SagaManagerImpl;

  beforeEach(async () => {
    const mockPrisma = createMockPrismaWithSagaInstance();
    const mockRedis = createMockRedis();
    const mockEventService = createMockEventService();

    manager = new SagaManagerImpl({
      prisma: mockPrisma as any,
      redis: mockRedis as any,
      eventService: mockEventService as any,
      scheduler,
      enableMetrics: true,
    });
    await manager.initialize();
  });

  afterEach(async () => {
    await manager.shutdown();
  });

  it("should complete a normal saga and reach COMPLETED status", async () => {
    const definition = createSimpleSagaDefinition();
    manager.registerSaga(definition);

    const instance = await manager.startSaga(definition.id, { accountId: TEST_ACCOUNT_ID });
    await awaitSagaEnded(manager, instance.id);

    const saga = await manager.getSaga(instance.id);
    expect(saga).toBeTruthy();
    expect(saga.status).toBe("COMPLETED");
  });

  it("should not re-execute a COMPLETED saga when continueSaga is called", async () => {
    const definition = createSimpleSagaDefinition();
    manager.registerSaga(definition);

    const instance = await manager.startSaga(definition.id, { accountId: TEST_ACCOUNT_ID });
    await awaitSagaEnded(manager, instance.id);

    const sagaBefore = await manager.getSaga(instance.id);
    expect(sagaBefore).toBeTruthy();
    expect(sagaBefore.status).toBe("COMPLETED");

    // continueSaga should reject terminal state
    await expect(manager.continueSaga(instance.id)).rejects.toThrow(
      /COMPLETED|terminal|cannot|not in/
    );

    // Status should still be COMPLETED (unchanged)
    const sagaAfter = await manager.getSaga(instance.id);
    expect(sagaAfter).toBeTruthy();
    expect(sagaAfter.status).toBe("COMPLETED");
  });

  it("should not re-execute a FAILED saga via continueSaga", async () => {
    const failDef = {
      id: "fail-guard-test",
      name: "Fail Guard Test",
      version: "1.0.0",
      steps: [new SuccessfulStep(), new FailingStep()],
    };
    manager.registerSaga(failDef);

    const instance = await manager.startSaga(failDef.id, { accountId: TEST_ACCOUNT_ID });
    await awaitSagaEnded(manager, instance.id);

    const sagaAfterFail = await manager.getSaga(instance.id);
    expect(sagaAfterFail).toBeTruthy();
    expect(sagaAfterFail.status).toBe("FAILED");

    // Try to continue it — should be rejected by lifecycle guard
    await expect(manager.continueSaga(instance.id)).rejects.toThrow();

    // Status should remain FAILED
    const sagaStill = await manager.getSaga(instance.id);
    expect(sagaStill).toBeTruthy();
    expect(sagaStill.status).toBe("FAILED");
  });

  it("should allow PENDING saga to start execution normally", async () => {
    const definition = createSimpleSagaDefinition();
    manager.registerSaga(definition);

    // startSaga creates a PENDING saga and then executes it
    const instance = await manager.startSaga(definition.id, { accountId: TEST_ACCOUNT_ID });
    expect(instance).toBeTruthy();

    // Wait for async execution
    await awaitSagaEnded(manager, instance.id);

    const saga = await manager.getSaga(instance.id);
    expect(saga).toBeTruthy();
    // Should have progressed past PENDING to COMPLETED
    expect(saga.status).toBe("COMPLETED");
  });
});

/** Publishes the existing draft to the channels through a new saga; the jobs it enqueued. */
async function publishDraftTo(channelIds: string[]): Promise<QueueJob[]> {
  const { integration, routes, mockRedis } = await buildIntegration();
  const start = routes.get("POST:/sagas/post-publishing/start");
  if (!start) throw new Error("the integration registered no start route");
  const request = makeStartRequest({ channelIds });
  request.body = {
    mode: "publish-now",
    projectId: request.body.projectId,
    postId: TEST_EXISTING_DRAFT_POST_ID,
    channelIds,
  };

  try {
    await start(request, passthroughReply);
    await awaitEverySagaParked(mockRedis);
    return queueOf(integration).enqueuedJobs;
  } finally {
    await integration.shutdown();
  }
}

describe("V4: Deterministic dedupeKey", () => {
  it("should generate deterministic dedupeKey without randomUUID", async () => {
    const channelIds = TEST_CHANNEL_IDS.slice(0, 1);

    const jobs = [...(await publishDraftTo(channelIds)), ...(await publishDraftTo(channelIds))];

    // Two sagas, each with an id of its own, and one key.
    expect(new Set(jobs.map((job) => job.payload.sagaId)).size).toBe(2);
    expect(new Set(jobs.map((job) => job.dedupeKey)).size).toBe(1);
  });

  it("should produce the same dedupeKey for same postId + channelId", async () => {
    const channelIds = TEST_CHANNEL_IDS.slice(0, 1);

    const [first] = await publishDraftTo(channelIds);
    const [second] = await publishDraftTo(channelIds);

    expect(first?.dedupeKey).toBe(`publish-${TEST_EXISTING_DRAFT_POST_ID}-${channelIds[0]}`);
    expect(second?.dedupeKey).toBe(first?.dedupeKey);
  });

  it("should produce different dedupeKeys for different channelIds", async () => {
    const jobs = await publishDraftTo(TEST_CHANNEL_IDS.slice(0, 2));

    expect(jobs).toHaveLength(2);
    expect(new Set(jobs.map((job) => job.dedupeKey)).size).toBe(2);
  });
});
