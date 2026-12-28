/**
 * Shared test helpers for SagaIntegration test suites.
 *
 * Provides lightweight mock factories for Fastify, EventService, CQRSBus,
 * Redis and QueuePort so every test file can set up its own isolated
 * integration instance without sharing mutable state.
 *
 * @file sagaIntegration.helpers.ts
 * @description Test helpers for saga integration helpers
 * @layer infrastructure
 */

import { vi } from "vitest";
import { EventStoreEvent } from "@shared/types/events.js";
import { Command } from "@shared/types/cqrs.js";
import { ok } from "@shared/types";
import type { JobStatesAggregate, QueuePort, QueueJob, QueueHealth } from "@ports/core";
import type { Result } from "@shared/types";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";
import { untilValue } from "@packages/vitest-shared/determinism";
import { SagaIntegration } from "../../src/saga/SagaIntegration.js";
import { sagaRowWrites, type SagaRowWrites } from "./sagaManager.test-helpers.js";

export const TEST_CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
export const TEST_ACCOUNT_ID = "22222222-2222-4222-8222-222222222222";
export const TEST_PROJECT_ID = "33333333-3333-4333-8333-333333333333";
export const TEST_CHANNEL_IDS = [
  "44444444-4444-4444-8444-444444444444",
  "55555555-5555-4555-8555-555555555555",
  "66666666-6666-4666-8666-666666666666",
];

/** UUID of an existing DRAFT post owned by TEST_PROJECT_ID. The mock post
 * repo recognises this id; any other id resolves to NotFound. */
export const TEST_EXISTING_DRAFT_POST_ID = "77777777-7777-4777-8777-777777777777";

// ---------------------------------------------------------------------------
// Mock type definitions
// ---------------------------------------------------------------------------

export interface MockFastifyInstance {
  prisma: { $queryRaw: () => Promise<{ result: number }[]> };
  post: (path: string, optionsOrHandler: unknown, handler?: (req: any, reply: any) => any) => void;
  get: (path: string, optionsOrHandler: unknown, handler?: (req: any, reply: any) => any) => void;
  registeredRoutes: Map<string, (req: any, reply: any) => any>;
}

export interface MockEventService {
  initialize: () => Promise<void>;
  publishEvent: (event: EventStoreEvent) => Promise<void>;
  appendEventInTx: (tx: unknown, event: EventStoreEvent) => Promise<void>;
  broadcastEvent: (event: EventStoreEvent) => Promise<void>;
  publishedEvents: EventStoreEvent[];
}

export interface MockCQRSBus {
  executeCommand: (command: Command) => Promise<{ success: boolean; data: unknown }>;
  executedCommands: Command[];
}

export interface MockRedis {
  setex: (key: string, ttl: number, data: string) => Promise<void>;
  get: (key: string) => Promise<string | null>;
  keys: (pattern: string) => Promise<string[]>;
  ping: () => Promise<string>;
}

/**
 * Subscriber-mode Redis double for the saga pub/sub connection injected via
 * `sagaSubscriber`. Records subscribe/message wiring so tests can assert the
 * INJECTED connection is the one used (not a self-constructed one).
 */
export interface MockSubscriber {
  connect: ReturnType<typeof vi.fn>;
  on: ReturnType<typeof vi.fn>;
  subscribe: ReturnType<typeof vi.fn>;
  unsubscribe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}

/**
 * MockQueue tracks every enqueued job for assertions.
 * Implements the QueuePort interface from @ports/core.
 */
export interface MockQueue extends QueuePort {
  enqueuedJobs: QueueJob[];
}

export interface MockPrisma {
  $queryRaw: (query: any) => Promise<any>;
  $executeRaw: (query: any) => Promise<any>;
  $transaction: <T>(fn: (tx: MockPrisma) => Promise<T>) => Promise<T>;
  sagaInstance: SagaRowWrites & {
    /** The boot load counts before it pages, so it can report what it deferred. */
    count: (args?: any) => Promise<number>;
    findMany: (args?: any) => Promise<any[]>;
    findUnique: (args: any) => Promise<any>;
  };
}

// ---------------------------------------------------------------------------
// Factory functions
// ---------------------------------------------------------------------------

/**
 * @description An in-memory Prisma double for the saga rows the engine reads and writes, built on
 *   the compare-and-swap model every saga double shares; its transaction runs the callback against
 *   the same double.
 * @returns A fresh double with an empty store.
 */
export function createMockPrisma(): MockPrisma {
  const store = new Map<string, any>();

  /**
   * The rows a status predicate selects. Shared by `count` and `findMany` so the
   * deferred figure the boot load reports is computed against the same set it
   * pages — which is the property the real read gets from doing both inside one
   * transaction.
   */
  const matching = (args?: any): any[] => {
    if (!args?.where) return Array.from(store.values());
    const statuses: string[] = args.where.status?.in ?? [];
    return Array.from(store.values()).filter((v: any) =>
      statuses.length ? statuses.includes(v.status) : true
    );
  };

  const mock: MockPrisma = {
    $queryRaw: async () => [{ result: 1 }],
    $executeRaw: async () => 1,
    $transaction: async <T>(fn: (tx: MockPrisma) => Promise<T>) => fn(mock),
    sagaInstance: {
      // The engine's compare-and-swap and its create of a new row, modelled once for every
      // saga double.
      ...sagaRowWrites(store),
      // The boot load counts twice inside its ONE read boundary: the rows it
      // is about to page, and the COMPENSATING rows it deliberately never
      // loads. Routed by the predicate so the two cannot be confused.
      count: async (args?: any) =>
        args?.where?.status === "COMPENSATING"
          ? Array.from(store.values()).filter((v: any) => v.status === "COMPENSATING").length
          : matching(args).length,
      findMany: async (args?: any) => {
        const rows = matching(args);
        return typeof args?.take === "number" ? rows.slice(0, args.take) : rows;
      },
      findUnique: async (args: any) => {
        return store.get(args.where.id) ?? null;
      },
    },
  };
  return mock;
}

/**
 * @description A Fastify double that records each `get` and `post` handler under `METHOD:path`, so
 *   a test can call a route handler directly without an HTTP layer.
 * @returns A fresh double with no routes registered.
 */
export function createMockFastify(): MockFastifyInstance {
  const registeredRoutes = new Map<string, (req: any, reply: any) => any>();
  const resolveHandler = (
    optionsOrHandler: unknown,
    handler?: (req: any, reply: any) => any
  ): ((req: any, reply: any) => any) => {
    if (typeof optionsOrHandler === "function") {
      return optionsOrHandler as (req: any, reply: any) => any;
    }
    if (typeof handler !== "function") {
      throw new Error("Mock fastify: handler must be a function");
    }
    return handler;
  };
  return {
    prisma: { $queryRaw: async () => [{ result: 1 }] },
    post: (path, optionsOrHandler, handler) => {
      registeredRoutes.set(`POST:${path}`, resolveHandler(optionsOrHandler, handler));
    },
    get: (path, optionsOrHandler, handler) => {
      registeredRoutes.set(`GET:${path}`, resolveHandler(optionsOrHandler, handler));
    },
    registeredRoutes,
  };
}

/**
 * @description An event-service double that records every published or transactionally appended
 *   event in `publishedEvents`, so a test can assert what the integration emitted; broadcasting
 *   does nothing.
 * @returns A fresh double with no recorded events.
 */
export function createMockEventService(): MockEventService {
  const publishedEvents: EventStoreEvent[] = [];
  return {
    initialize: async () => {},
    publishEvent: async (event: EventStoreEvent) => {
      publishedEvents.push(event);
    },
    appendEventInTx: async (_tx: unknown, event: EventStoreEvent) => {
      publishedEvents.push(event);
    },
    broadcastEvent: async () => {
      // No-op in tests; appendEventInTx already recorded the event.
    },
    publishedEvents,
  };
}

/**
 * @description A CQRS bus double that records every executed command and answers each with
 *   success, echoing the command's aggregate id at version 1.
 * @returns A fresh double with no recorded commands.
 */
export function createMockCQRSBus(): MockCQRSBus {
  const executedCommands: Command[] = [];
  return {
    executeCommand: async (command: Command) => {
      executedCommands.push(command);
      return { success: true, data: { id: command.aggregateId, version: 1 } };
    },
    executedCommands,
  };
}

/**
 * @description An in-memory Redis double for the engine's hot cache: `setex` stores without
 *   expiring, `keys` matches by prefix, and `ping` always answers `PONG`.
 * @returns A fresh double with an empty store.
 */
export function createMockRedis(): MockRedis {
  const storage = new Map<string, string>();
  return {
    setex: async (key: string, _ttl: number, data: string) => {
      storage.set(key, data);
    },
    get: async (key: string) => storage.get(key) ?? null,
    keys: async (pattern: string) => {
      const prefix = pattern.replace("*", "");
      return Array.from(storage.keys()).filter((k) => k.startsWith(prefix));
    },
    ping: async () => "PONG",
  };
}

/**
 * @description Build a subscriber-mode Redis double. `setupEventHandling()` calls
 * `connect()`, `on()`, then `subscribe(channel)` on the INJECTED connection —
 * recording these lets tests prove the injected subscriber is the one used.
 * @returns A double whose every method is a `vi.fn` spy.
 */
export function createMockSubscriber(): MockSubscriber {
  return {
    connect: vi.fn(async () => undefined),
    on: vi.fn(),
    subscribe: vi.fn(async () => undefined),
    unsubscribe: vi.fn(async () => undefined),
    disconnect: vi.fn(),
  };
}

/**
 * @description A `QueuePort` double that records every enqueued job in `enqueuedJobs`, giving a
 *   job that carries no id a `mock-job-<n>` one, and reports a connected, healthy queue whose jobs
 *   are all pending.
 * @returns A fresh double with no enqueued jobs.
 */
export function createMockQueue(): MockQueue {
  const enqueuedJobs: QueueJob[] = [];
  let jobCounter = 0;

  return {
    enqueuedJobs,
    async enqueue(job: QueueJob): Promise<Result<string, "CONNECTION_ERROR" | "VALIDATION_ERROR">> {
      jobCounter++;
      const jobId = job.id ?? `mock-job-${jobCounter}`;
      enqueuedJobs.push({ ...job, id: jobId });
      return ok(jobId);
    },
    async health(): Promise<Result<QueueHealth, "CONNECTION_ERROR">> {
      return ok({
        connected: true,
        waiting: enqueuedJobs.length,
        active: 0,
        completed: 0,
        failed: 0,
        consumers: 1,
      });
    },
    async getJobStates(jobIds: string[]): Promise<Result<JobStatesAggregate, "CONNECTION_ERROR">> {
      return ok({ completed: 0, failed: 0, pending: jobIds.length });
    },
  };
}

function createMockProjectRepo() {
  return {
    findById: async (id: any) => {
      const idStr = id?.toString?.() ?? String(id);
      if (idStr === TEST_PROJECT_ID) {
        // Duck-typed Project: SagaIntegration only reads `project.accountId.toString()`.
        return ok({
          accountId: { toString: () => TEST_ACCOUNT_ID },
        }) as any;
      }
      return { ok: false, error: { kind: "NotFound" } } as any;
    },
    findByIdIncludingDeleted: async (id: any) => {
      const idStr = id?.toString?.() ?? String(id);
      if (idStr === TEST_PROJECT_ID) {
        return ok({
          accountId: { toString: () => TEST_ACCOUNT_ID },
        }) as any;
      }
      return { ok: false, error: { kind: "NotFound" } } as any;
    },
    findByAccountId: async () => [],
    delete: async () => ok(undefined),
    restore: async () => ok(undefined),
    hardDelete: async () => ok(undefined),
    findByName: async () => null,
    findPublishLogsByProjectId: async () => [],
  };
}

function createMockPostRepo() {
  return {
    findById: async (id: any) => {
      const idStr = id?.toString?.() ?? String(id);
      if (idStr === TEST_EXISTING_DRAFT_POST_ID) {
        // Duck-typed PostAggregate: SagaIntegration only reads
        // `post.projectId.toString()` and `post.status.value`.
        return ok({
          projectId: { toString: () => TEST_PROJECT_ID },
          status: { value: "DRAFT" },
        }) as any;
      }
      return { ok: false, error: { kind: "NotFound" } } as any;
    },
    save: async () => ok(undefined),
    delete: async () => ok(undefined),
    exists: async () => false,
  };
}

function createMockChannelRepo() {
  return {
    findById: async () => ({ ok: false, error: {} }),
    findIdsByProjectId: async () => TEST_CHANNEL_IDS.map((cid) => ({ toString: () => cid })) as any,
    findByProjectId: async () =>
      TEST_CHANNEL_IDS.map((cid) => ({
        id: { toString: () => cid },
      })) as any,
    bulkMarkForReauthByProvider: async () => ({ count: 0, channelIds: [] }),
    bulkSoftDeleteByProvider: async () => ({ count: 0, channelIds: [] }),
    findPrimaryByProjectAndProvider: async () => ({ ok: false, error: {} }),
    findByProjectProviderAccount: async () => null,
    findUsageByChannelIds: async () => new Map(),
    save: async () => ok(undefined),
    delete: async () => ok(undefined),
    hardDelete: async () => ok(undefined),
  };
}

/**
 * @description Build a fully initialized SagaIntegration with isolated mocks.
 * Returns the integration instance AND the registered-routes map so callers
 * can invoke handlers directly without going through a real HTTP layer.
 * @returns The initialized integration, its registered routes, and the doubles a test asserts on.
 */
export async function buildIntegration(): Promise<{
  integration: SagaIntegration;
  routes: Map<string, (req: any, reply: any) => any>;
  mockEventService: MockEventService;
  mockCQRSBus: MockCQRSBus;
  mockRedis: MockRedis;
  mockSubscriber: MockSubscriber;
}> {
  const mockFastify = createMockFastify();
  const mockEventService = createMockEventService();
  const mockCQRSBus = createMockCQRSBus();
  const mockRedis = createMockRedis();
  const mockSubscriber = createMockSubscriber();
  const mockPrisma = createMockPrisma();
  const mockQueue = createMockQueue();

  const integration = new SagaIntegration({
    fastify: mockFastify as any,
    prisma: mockPrisma as any,
    eventService: mockEventService as any,
    cqrsBus: mockCQRSBus as any,
    redis: mockRedis as any,
    sagaSubscriber: mockSubscriber as any,
    queues: publishQueues(mockQueue),
    scheduler: new NoopBackgroundTaskScheduler(),
    projectRepository: createMockProjectRepo() as any,
    channelRepository: createMockChannelRepo() as any,
    postRepository: createMockPostRepo() as any,
  });

  await integration.initialize();

  return {
    integration,
    routes: mockFastify.registeredRoutes,
    mockEventService,
    mockCQRSBus,
    mockRedis,
    mockSubscriber,
  };
}

/**
 * @description Builds a request for the `POST /sagas/post-publishing/start` handler: a body shaped
 *   by `mode` (a draft names no channels, a schedule adds `scheduledAt` an hour ahead) from a
 *   customer user with the OWNER role in the test account.
 * @param overrides - The fields to change from the defaults: publish-now mode, the test project
 *   and the first test channel.
 * @returns The request object the handler reads.
 */
export function makeStartRequest(
  overrides: Partial<{
    body: string;
    channelIds: string[];
    priority: string;
    mode: "draft" | "schedule" | "publish-now";
    scheduledAt: string;
    title: string;
    locale: string;
    projectId: string;
    accountId: string;
  }> = {}
) {
  const mode = overrides.mode ?? "publish-now";
  const baseBody = {
    projectId: overrides.projectId ?? TEST_PROJECT_ID,
    locale: overrides.locale ?? "en",
    body: overrides.body ?? "Test post content",
    tags: [],
    mediaIds: [],
    ...(overrides.title ? { title: overrides.title } : {}),
  };

  let body: Record<string, unknown>;
  if (mode === "draft") {
    body = { mode, ...baseBody };
  } else if (mode === "schedule") {
    body = {
      mode,
      ...baseBody,
      channelIds: overrides.channelIds ?? [TEST_CHANNEL_IDS[0]],
      scheduledAt: overrides.scheduledAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    };
  } else {
    body = {
      mode,
      ...baseBody,
      channelIds: overrides.channelIds ?? [TEST_CHANNEL_IDS[0]],
    };
  }

  return {
    body,
    customerUser: {
      id: TEST_CUSTOMER_ID,
      accountId: overrides.accountId ?? TEST_ACCOUNT_ID,
      roleId: "role-owner",
      roleName: "OWNER",
      permissions: [],
    },
    headers: {},
    ip: "127.0.0.1",
  };
}

/** Minimal reply stub that returns whatever is sent. */
export const passthroughReply = { send: (data: any) => data };

/**
 * @description The queues an integration is given: the publish queue alone, so one that asks for
 * another ends its test.
 * @param queue - The double behind the publish queue.
 * @returns The queues, by name.
 */
export function publishQueues<Q>(queue: Q): { forQueue(queueName: string): Q } {
  return {
    forQueue: (queueName) => {
      if (queueName !== "publish") throw new Error(`the saga asked for the queue ${queueName}`);
      return queue;
    },
  };
}

/**
 * @description The queue double the integration enqueues on, reached through a documented cast: the harness
 * builds it inside `buildIntegration` and hands back no reference, and the integration keeps its
 * configuration private.
 * @param integration - The integration `buildIntegration` returned.
 * @returns Its queue double, with the jobs enqueued so far.
 */
export function queueOf(integration: SagaIntegration): MockQueue {
  type Held = { config: { queues: ReturnType<typeof publishQueues<MockQueue>> } };
  return (integration as unknown as Held).config.queues.forQueue("publish");
}

/** The statuses a saga never leaves. */
const TERMINAL_STATUSES: readonly unknown[] = ["COMPLETED", "FAILED", "COMPENSATED"];

/**
 * @description Waits until the pass the start deferred has parked the saga, a retry scheduled or an ending
 * reached, and returns the record the hot cache then holds. Over these doubles the pass stops at
 * the pivot's reread check, because the post repository knows no post the create step made, and
 * schedules a retry that no scheduler fires, so the record no longer changes once parked.
 * @param redis - The cache double the integration writes its sagas to.
 * @param sagaId - The saga to wait for.
 * @returns The saga's cached record, as the JSON text the cache holds.
 */
export async function awaitParked(redis: MockRedis, sagaId: string): Promise<string> {
  return await untilValue(
    async () => {
      const cached = await redis.get(`saga:${sagaId}`);
      if (cached === null) return null;
      const record = JSON.parse(cached) as { status?: unknown; nextRetryAt?: unknown };
      const parked = record.nextRetryAt !== undefined || TERMINAL_STATUSES.includes(record.status);
      return parked ? cached : null;
    },
    {
      description: `the first pass over saga ${sagaId} to park it`,
      timeoutMs: 3_000,
      intervalMs: 5,
    }
  );
}

/**
 * @description Waits until every saga the test started is parked. Shutting down under a running pass leaves it
 * advancing against a stopped manager after the test ended, so no pass may outlive its test.
 * @param redis - The cache double the integration writes its sagas to.
 */
export async function awaitEverySagaParked(redis: MockRedis): Promise<void> {
  for (const key of await redis.keys("saga:*")) {
    await awaitParked(redis, key.slice("saga:".length));
  }
}
