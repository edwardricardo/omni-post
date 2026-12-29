/**
 * @file publishHandlerTenantScope.test.ts
 * @description Unit tests for how a publish job acquires its tenant scope. The payload's
 *   `accountId` is the job's one source of a tenant: the credential lookup is confined to it, and
 *   a payload that names none, which only a malformed job holds since a queue's data is not typed
 *   at run time, is refused with `CREDENTIALS_LOOKUP_SCOPE_MISSING` before its RUNNING row, with
 *   no channel read and no provider called, and the saga a refused job names hears of the failure.
 *   And, once the scope is known, what a job does when its credential lookup
 *   fails, on the single-post path and on the thread path alike: an unreadable
 *   envelope and a failed lookup reject with the registered error after a row
 *   and metrics of their own, and credentials that are not found end the job as
 *   `AUTH`; the thread path ends the timers it started.
 * @layer infrastructure
 */

import { describe, it, beforeEach, vi, expect } from "vitest";
import type pino from "pino";
import { Registry } from "prom-client";
import {
  COMMON_ERRORS,
  CREDENTIALS_ERRORS,
  RegisteredError,
  err,
  type RenderedContent,
} from "@shared/types";
import { PublishHandler } from "../src/publishHandler.js";
import type {
  PublishJobInput,
  PublishProvider,
  PublishRepo,
  SagaNotifier,
} from "../src/publishHandlerTypes.js";
import {
  createMockProvider,
  createMockRepo,
  createTestDeps,
  createTestPublishReceipt,
  createTestRenderedPost,
  createTestThreadPlan,
  createTestThreadReceipt,
  createTestWorkerMetrics,
} from "./setup.js";

const CHANNEL_ID = "ch-1";
const POST_ID = "post-001";
const PAYLOAD_ACCOUNT_ID = "acct-payload";
const SAGA_ID = "saga-001";

interface LoggedCall {
  context: Record<string, unknown>;
  message: string;
}

/** Logger double that records what each level was called with. */
function createRecordingLogger(): {
  logger: pino.Logger;
  warns: LoggedCall[];
} {
  const warns: LoggedCall[] = [];
  const logger = {
    info: vi.fn(),
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn((context: Record<string, unknown>, message: string) => {
      warns.push({ context, message });
    }),
  } as unknown as pino.Logger;
  return { logger, warns };
}

/** A message the handler published to the saga orchestrator, its body parsed as the saga reads it. */
interface SagaNotification {
  channel: string;
  event: unknown;
}

/** Saga notifier double that records every message, in order, on the channel it was sent to. */
function createRecordingSagaNotifier(): {
  notifier: SagaNotifier;
  notifications: SagaNotification[];
} {
  const notifications: SagaNotification[] = [];
  const notifier: SagaNotifier = {
    publish: async (channel, message) => {
      notifications.push({ channel, event: JSON.parse(message) as unknown });
      return 1;
    },
  };
  return { notifier, notifications };
}

/** Publish-log rows the handler wrote, in order. */
interface LoggedPublish {
  status: string;
  payload: Record<string, unknown>;
}

function createRecordingRepo(): {
  repo: PublishRepo;
  logs: LoggedPublish[];
} {
  const base = createMockRepo();
  const logs: LoggedPublish[] = [];
  const repo: PublishRepo = {
    ...base,
    logPublish: async (input) => {
      logs.push({ status: input.status, payload: input.payload });
      return { ok: true, value: {} };
    },
  };
  return { repo, logs };
}

async function readCounter(
  metricsRegistry: Registry,
  name: string
): Promise<Array<{ labels: Record<string, string | number>; value: number }>> {
  const snapshot = await metricsRegistry.getMetricsAsJSON();
  const metric = snapshot.find((entry) => entry.name === name);
  return (metric?.values ?? []) as Array<{
    labels: Record<string, string | number>;
    value: number;
  }>;
}

/** A stored envelope the workers' keys cannot read, as the resolver passes it on. */
const UNREADABLE = RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE, {
  keyVersion: 7,
});

/** No credentials for the channel in the job's tenant, as the resolver answers it. */
const NOT_FOUND = RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_NOT_FOUND);

/** A lookup refused because the job named no tenant, as the repository answers it. */
const SCOPE_MISSING = RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_SCOPE_MISSING);

/**
 * The failures that take the failed-lookup branch: a lookup that failed, and a registered code the
 * handler does not know, which must land on this branch because it marks nothing and lets a retry
 * pass.
 */
const FAILED_LOOKUPS = [
  RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED),
  RegisteredError.of(COMMON_ERRORS.INTERNAL_ERROR),
].map((failure) => ({ code: failure.code, failure }));

/** What a failed lookup leaves behind: its row and the labels of its two error counters. */
interface ExpectedTrail {
  /** The failure row's payload, its correlation id aside. */
  readonly row: Record<string, unknown>;
  readonly errorType: string;
  readonly component: string;
  readonly recoverable: "true" | "false";
  /** Whether the per-provider failure counter moves; it does only where credentials are absent. */
  readonly providerFailure: boolean;
}

const UNREADABLE_TRAIL: ExpectedTrail = {
  row: { error: "CREDENTIALS_UNREADABLE", keyVersion: 7 },
  errorType: "credentials_unreadable",
  component: "publisher",
  recoverable: "false",
  providerFailure: false,
};

/** A lookup that named no tenant: the job is at fault, not the database, and no retry passes. */
const SCOPE_MISSING_TRAIL: ExpectedTrail = {
  row: { error: "CREDENTIALS_LOOKUP_SCOPE_MISSING" },
  errorType: "credentials_lookup_scope_missing",
  component: "publisher",
  recoverable: "false",
  providerFailure: false,
};

const NOT_FOUND_TRAIL: ExpectedTrail = {
  row: { error: "AUTH" },
  errorType: "auth_error",
  component: "publisher",
  recoverable: "true",
  providerFailure: true,
};

/** The trail of a failed lookup, whose row names the failure's own code. */
function failedLookupTrail(code: string): ExpectedTrail {
  return {
    row: { error: code },
    errorType: "credentials_lookup_failed",
    component: "database",
    recoverable: "true",
    providerFailure: false,
  };
}

/** Each kind of failed lookup, with the trail it leaves and the error its job rejects with. */
const EVERY_LOOKUP_FAILURE = [
  { code: UNREADABLE.code, failure: UNREADABLE, trail: UNREADABLE_TRAIL, rejection: UNREADABLE },
  {
    code: SCOPE_MISSING.code,
    failure: SCOPE_MISSING,
    trail: SCOPE_MISSING_TRAIL,
    rejection: SCOPE_MISSING,
  },
  ...FAILED_LOOKUPS.map(({ code, failure }) => ({
    code,
    failure,
    trail: failedLookupTrail(code),
    rejection: failure,
  })),
  {
    code: NOT_FOUND.code,
    failure: NOT_FOUND,
    trail: NOT_FOUND_TRAIL,
    rejection: new Error("AUTH"),
  },
];

/** The publish log rows a job writes when its lookup fails: RUNNING, then the failure's row. */
function publishLogsAfterFailedLookup(
  contentType: "single" | "thread",
  trail: ExpectedTrail
): LoggedPublish[] {
  return [
    {
      status: "RUNNING",
      payload: {
        contentType,
        needsThreading: contentType === "thread",
        correlationId: expect.any(String),
      },
    },
    { status: "ERR", payload: { ...trail.row, correlationId: expect.any(String) } },
  ];
}

/** The failure counters a job moves when its lookup fails, as `readFailureCounters` reads them. */
function failureCountersAfterFailedLookup(
  contentType: "single" | "thread" | "unknown",
  trail: ExpectedTrail
) {
  return {
    worker_publish_errors_total: [
      {
        labels: {
          provider: "x",
          content_type: contentType,
          error_type: trail.errorType,
          channel_id: CHANNEL_ID,
        },
        value: 1,
      },
    ],
    worker_errors_by_type_total: [
      {
        labels: {
          component: trail.component,
          error_type: trail.errorType,
          recoverable: trail.recoverable,
        },
        value: 1,
      },
      {
        labels: { component: "worker", error_type: "job_failed", recoverable: "true" },
        value: 1,
      },
    ],
    omnipost_posts_publish_failed_total: [{ labels: {}, value: 1 }],
    omnipost_provider_publish_failure_total: trail.providerFailure
      ? [{ labels: { provider: "x" }, value: 1 }]
      : [],
    worker_jobs_failed_total: [{ labels: { error_category: "processing_error" }, value: 1 }],
    worker_thread_errors_total: [],
  };
}

/** How many observations each label set of a histogram holds, read from its `_count` series. */
async function readObservationCounts(
  metricsRegistry: Registry,
  name: string
): Promise<Array<{ labels: Record<string, string | number>; value: number }>> {
  const snapshot = await metricsRegistry.getMetricsAsJSON();
  const metric = snapshot.find((entry) => entry.name === name);
  const values = (metric?.values ?? []) as Array<{
    labels: Record<string, string | number>;
    value: number;
    metricName?: string;
  }>;
  return values
    .filter((entry) => entry.metricName === `${name}_count`)
    .map(({ labels, value }) => ({ labels, value }));
}

/**
 * What the timers of a publish attempt left behind: the in-progress thread gauge, and how many
 * times each duration histogram was observed, by label set.
 */
async function readTimers(metricsRegistry: Registry) {
  return {
    threadsInProgress: await readCounter(metricsRegistry, "worker_threads_in_progress"),
    publishDuration: await readObservationCounts(
      metricsRegistry,
      "worker_publish_duration_seconds"
    ),
    threadDuration: await readObservationCounts(metricsRegistry, "worker_thread_duration_seconds"),
    providerRequestDuration: await readObservationCounts(
      metricsRegistry,
      "worker_provider_request_duration_seconds"
    ),
  };
}

/** The counters a failed publish job can move. */
const FAILURE_COUNTERS = [
  "worker_publish_errors_total",
  "worker_errors_by_type_total",
  "omnipost_posts_publish_failed_total",
  "omnipost_provider_publish_failure_total",
  "worker_jobs_failed_total",
  "worker_thread_errors_total",
] as const;

/** Each of those counters by name, as `readCounter` reads it, whether it moved or not. */
async function readFailureCounters(
  metricsRegistry: Registry
): Promise<Record<string, Awaited<ReturnType<typeof readCounter>>>> {
  const read = await Promise.all(
    FAILURE_COUNTERS.map(async (name) => [name, await readCounter(metricsRegistry, name)] as const)
  );
  return Object.fromEntries(read);
}

/**
 * A handler, built from the suites' `createTestDeps`, whose credential lookup answers `failure`
 * for a post the provider renders as `rendered`, with every write and every provider call it
 * could make recorded. When `failureRowWrite` is given, the write of the ERR row raises it, as
 * the database does when it is down.
 */
function arrangeFailedLookup(
  failure: RegisteredError,
  rendered: RenderedContent,
  failureRowWrite?: Error
) {
  const { logger } = createRecordingLogger();
  const recording = createRecordingRepo();
  const repo = {
    ...recording.repo,
    logPublish: async (input: Parameters<PublishRepo["logPublish"]>[0]) => {
      if (failureRowWrite !== undefined && input.status === "ERR") {
        throw failureRowWrite;
      }
      return recording.repo.logPublish(input);
    },
    createThread: vi.fn(recording.repo.createThread),
    createTweet: vi.fn(recording.repo.createTweet),
    updateTweet: vi.fn(recording.repo.updateTweet),
  };
  const publish = vi.fn<PublishProvider["publish"]>(async () => ({
    ok: true,
    value: createTestPublishReceipt(),
  }));
  const publishThread = vi.fn<NonNullable<PublishProvider["publishThread"]>>(async () => ({
    ok: true,
    value: createTestThreadReceipt(),
  }));
  const resolveCalls: Array<{ channelId: string; accountId: string }> = [];
  const metricsRegistry = new Registry();
  const handler = new PublishHandler(
    createTestDeps({
      repo,
      providerRegistry: {
        x: {
          ...createMockProvider(),
          render: () => ({ ok: true, value: rendered }),
          publish,
          publishThread,
        },
      },
      credentialResolver: {
        resolve: async (channelId: string, accountId: string) => {
          resolveCalls.push({ channelId, accountId });
          return err(failure);
        },
      },
      workerMetrics: createTestWorkerMetrics(metricsRegistry),
      logger,
    })
  );
  return {
    handler,
    logger,
    logs: recording.logs,
    repo,
    publish,
    publishThread,
    resolveCalls,
    metricsRegistry,
  };
}

/**
 * A handler, built from the suites' `createTestDeps`, whose credential lookup succeeds for a post
 * the provider renders as a single post, or as `rendered` when it is given, with every repository
 * member the handler reads, every publish-log row it writes, every thread it creates, every
 * credential lookup, every provider call and every saga notification recorded. The repository is
 * read through a proxy, so a lookup of any member, one this suite never names included, lands in
 * `repoReads`. When `failureRowWrite` is given, the write of the ERR row raises it, as the database
 * does when it is down.
 */
function arrangePublishJob(
  options: { readonly rendered?: RenderedContent; readonly failureRowWrite?: Error } = {}
) {
  const { rendered, failureRowWrite } = options;
  const { logger, warns } = createRecordingLogger();
  const saga = createRecordingSagaNotifier();
  const recording = createRecordingRepo();
  const repoReads: string[] = [];
  const createThread = vi.fn(recording.repo.createThread);
  const getPostById = vi.fn(recording.repo.getPostById);
  const writing: PublishRepo = {
    ...recording.repo,
    getPostById,
    logPublish: async (input) => {
      if (failureRowWrite !== undefined && input.status === "ERR") {
        throw failureRowWrite;
      }
      return recording.repo.logPublish(input);
    },
    createThread,
  };
  const repo = new Proxy(writing, {
    get(target, member) {
      repoReads.push(String(member));
      return Reflect.get(target, member);
    },
  });
  const publish = vi.fn<PublishProvider["publish"]>(async () => ({
    ok: true,
    value: createTestPublishReceipt(),
  }));
  const publishThread = vi.fn<NonNullable<PublishProvider["publishThread"]>>(async () => ({
    ok: true,
    value: createTestThreadReceipt(),
  }));
  const resolveCalls: Array<{ channelId: string; accountId: string }> = [];
  const metricsRegistry = new Registry();
  const handler = new PublishHandler(
    createTestDeps({
      repo,
      providerRegistry: {
        x: {
          ...createMockProvider(),
          ...(rendered !== undefined && { render: () => ({ ok: true, value: rendered }) }),
          publish,
          publishThread,
        },
      },
      credentialResolver: {
        resolve: async (channelId: string, accountId: string) => {
          resolveCalls.push({ channelId, accountId });
          return { ok: true, value: { accessToken: "test-token" } };
        },
      },
      workerMetrics: createTestWorkerMetrics(metricsRegistry),
      logger,
      notifyRedis: saga.notifier,
    })
  );
  return {
    handler,
    logger,
    warns,
    sagaNotifications: saga.notifications,
    logs: recording.logs,
    repoReads,
    getPostById,
    createThread,
    publish,
    publishThread,
    resolveCalls,
    metricsRegistry,
  };
}

/**
 * Payloads that name no tenant, as a queue whose data is not typed at run time can deliver them;
 * the declared type is set aside on purpose, because it is what such a payload breaks.
 */
const UNSCOPED_PAYLOADS: ReadonlyArray<{ shape: string; payload: PublishJobInput["payload"] }> = [
  {
    shape: "holds no accountId",
    payload: { postId: POST_ID, channelId: CHANNEL_ID } as unknown as PublishJobInput["payload"],
  },
  {
    shape: "holds an empty accountId",
    payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: "" },
  },
  {
    shape: "holds an accountId of blanks only",
    payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: "   " },
  },
  {
    shape: "holds an accountId that is not a string",
    payload: {
      postId: POST_ID,
      channelId: CHANNEL_ID,
      accountId: 42,
    } as unknown as PublishJobInput["payload"],
  },
  {
    shape: "holds an accountId that is an object",
    payload: {
      postId: POST_ID,
      channelId: CHANNEL_ID,
      accountId: { not: "" },
    } as unknown as PublishJobInput["payload"],
  },
  {
    shape: "holds a null accountId",
    payload: {
      postId: POST_ID,
      channelId: CHANNEL_ID,
      accountId: null,
    } as unknown as PublishJobInput["payload"],
  },
];

describe("PublishHandler — publish job tenant scope", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("confines the credential lookup to the payload's accountId, publishes once with the credentials it resolved and writes RUNNING then OK, when the payload names its tenant", async () => {
    const arranged = arrangePublishJob();

    await arranged.handler.handleJob({
      payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      dedupeKey: "dk-payload",
    });

    expect(arranged.resolveCalls).toStrictEqual([
      { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
    ]);
    expect(arranged.publish.mock.calls).toEqual([
      [
        { channelId: CHANNEL_ID, post: createTestRenderedPost(), dedupeKey: "dk-payload" },
        { accessToken: "test-token" },
      ],
    ]);
    expect(arranged.logs).toEqual([
      {
        status: "RUNNING",
        payload: {
          contentType: "single",
          needsThreading: false,
          correlationId: expect.any(String),
        },
      },
      {
        status: "OK",
        payload: { ...createTestPublishReceipt(), correlationId: expect.any(String) },
      },
    ]);
    expect(arranged.repoReads).toStrictEqual([
      "getLogByDedupeKey",
      "getPostById",
      "logPublish",
      "logPublish",
    ]);
    expect(arranged.warns).toStrictEqual([]);
  });

  it("reads the job's post under the tenant its payload names", async () => {
    const arranged = arrangePublishJob();

    await arranged.handler.handleJob({
      payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      dedupeKey: "dk-post-tenant",
    });

    expect(arranged.getPostById.mock.calls).toEqual([[POST_ID, PAYLOAD_ACCOUNT_ID]]);
  });

  it.each(UNSCOPED_PAYLOADS)(
    "refuses the job with CREDENTIALS_LOOKUP_SCOPE_MISSING before its RUNNING row, after a row with the code and the credentials_lookup_scope_missing metrics, reading no post and no channel and calling no provider, when the payload $shape",
    async ({ payload }) => {
      const arranged = arrangePublishJob();

      await expect(
        arranged.handler.handleJob({ payload, dedupeKey: "dk-unscoped" })
      ).rejects.toMatchObject({
        name: "RegisteredError",
        code: SCOPE_MISSING.code,
        message: SCOPE_MISSING.message,
      });

      expect(arranged.logs).toEqual([
        {
          status: "ERR",
          payload: { error: SCOPE_MISSING.code, correlationId: expect.any(String) },
        },
      ]);
      expect(arranged.repoReads).toStrictEqual(["getLogByDedupeKey", "logPublish"]);
      expect(arranged.resolveCalls).toStrictEqual([]);
      expect(arranged.publish).not.toHaveBeenCalled();
      expect(arranged.publishThread).not.toHaveBeenCalled();
      expect(await readFailureCounters(arranged.metricsRegistry)).toEqual(
        failureCountersAfterFailedLookup("unknown", SCOPE_MISSING_TRAIL)
      );
      expect(
        await readCounter(arranged.metricsRegistry, "worker_correlation_requests_active")
      ).toEqual([{ labels: {}, value: 0 }]);
      expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
        [
          {
            err: expect.objectContaining({ code: SCOPE_MISSING.code }),
            dedupeKey: "dk-unscoped",
            provider: "x",
            channelId: CHANNEL_ID,
          },
          "Worker job error",
        ],
      ]);
    }
  );

  it("refuses a thread post with CREDENTIALS_LOOKUP_SCOPE_MISSING before its RUNNING row, after a row with the code and the credentials_lookup_scope_missing metrics under content_type unknown, creating no thread and calling no provider, when the payload holds no accountId", async () => {
    const arranged = arrangePublishJob({
      rendered: { type: "thread", content: createTestThreadPlan() },
    });
    const payload = {
      postId: POST_ID,
      channelId: CHANNEL_ID,
    } as unknown as PublishJobInput["payload"];

    await expect(
      arranged.handler.handleJob({ payload, dedupeKey: "dk-unscoped-thread" })
    ).rejects.toMatchObject({
      name: "RegisteredError",
      code: SCOPE_MISSING.code,
      message: SCOPE_MISSING.message,
    });

    expect(arranged.logs).toEqual([
      {
        status: "ERR",
        payload: { error: SCOPE_MISSING.code, correlationId: expect.any(String) },
      },
    ]);
    expect(arranged.resolveCalls).toStrictEqual([]);
    expect(arranged.createThread).not.toHaveBeenCalled();
    expect(arranged.publishThread).not.toHaveBeenCalled();
    expect(arranged.publish).not.toHaveBeenCalled();
    expect(await readFailureCounters(arranged.metricsRegistry)).toEqual(
      failureCountersAfterFailedLookup("unknown", SCOPE_MISSING_TRAIL)
    );
  });

  it("notifies the saga of publish.job.failed carrying the sentence the registry holds for CREDENTIALS_LOOKUP_SCOPE_MISSING, after the row with that code, when a job that carries a sagaId names no tenant", async () => {
    const arranged = arrangePublishJob();
    const payload = {
      postId: POST_ID,
      channelId: CHANNEL_ID,
      sagaId: SAGA_ID,
    } as unknown as PublishJobInput["payload"];

    await expect(
      arranged.handler.handleJob({ payload, dedupeKey: "dk-unscoped-saga" })
    ).rejects.toMatchObject({ name: "RegisteredError", code: SCOPE_MISSING.code });

    expect(arranged.sagaNotifications).toStrictEqual([
      {
        channel: "saga:events",
        event: {
          type: "publish.job.failed",
          data: {
            postId: POST_ID,
            channelId: CHANNEL_ID,
            provider: "x",
            error: SCOPE_MISSING.message,
          },
          metadata: { sagaId: SAGA_ID },
        },
      },
    ]);
    expect(arranged.logs).toEqual([
      {
        status: "ERR",
        payload: { error: SCOPE_MISSING.code, correlationId: expect.any(String) },
      },
    ]);
    expect(arranged.resolveCalls).toStrictEqual([]);
    expect(arranged.publish).not.toHaveBeenCalled();
  });

  it("rejects with the row write's own error and releases the job's correlation id, resolving no credentials and calling no provider, when the ERR row of a job whose payload names no tenant cannot be written", async () => {
    const rowWriteFailure = new Error("Connection terminated unexpectedly");
    const arranged = arrangePublishJob({ failureRowWrite: rowWriteFailure });

    await expect(
      arranged.handler.handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: "" },
        dedupeKey: "dk-unscoped-row-write",
      })
    ).rejects.toBe(rowWriteFailure);

    expect(
      await readCounter(arranged.metricsRegistry, "worker_correlation_requests_active")
    ).toEqual([{ labels: {}, value: 0 }]);
    expect(arranged.logs).toStrictEqual([]);
    expect(arranged.resolveCalls).toStrictEqual([]);
    expect(arranged.publish).not.toHaveBeenCalled();
    expect(arranged.publishThread).not.toHaveBeenCalled();
  });
});

// The handler reads the code a failed lookup carries and both paths leave the same trail for it:
// an unreadable envelope and a failed lookup reject with the registered error itself, after a row
// that names its code and metrics that say whether a retry may pass, and neither moves the
// per-provider failure counter, since no provider was called; credentials that are not found end
// the job as AUTH. No case reaches a provider.
describe("PublishHandler — a failed credential lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("on the single-post path rejects with CREDENTIALS_UNREADABLE after a row with its key version and the credentials_unreadable metrics, calling no provider, when the stored envelope is unreadable", async () => {
    const arranged = arrangeFailedLookup(UNREADABLE, {
      type: "single",
      content: createTestRenderedPost(),
    });

    await expect(
      arranged.handler.handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
        dedupeKey: "dk-unreadable-single",
      })
    ).rejects.toBe(UNREADABLE);

    expect(arranged.resolveCalls).toStrictEqual([
      { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
    ]);
    expect(arranged.logs).toEqual(publishLogsAfterFailedLookup("single", UNREADABLE_TRAIL));
    expect(await readFailureCounters(arranged.metricsRegistry)).toEqual(
      failureCountersAfterFailedLookup("single", UNREADABLE_TRAIL)
    );
    expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
      [
        {
          err: UNREADABLE,
          dedupeKey: "dk-unreadable-single",
          provider: "x",
          channelId: CHANNEL_ID,
        },
        "Worker job error",
      ],
    ]);
    expect(arranged.publish).not.toHaveBeenCalled();
    expect(arranged.publishThread).not.toHaveBeenCalled();
    expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
  });

  it("on the single-post path rejects with CREDENTIALS_LOOKUP_SCOPE_MISSING after a row with its code and the credentials_lookup_scope_missing metrics, which say no retry passes, calling no provider, when the lookup named no tenant", async () => {
    const arranged = arrangeFailedLookup(SCOPE_MISSING, {
      type: "single",
      content: createTestRenderedPost(),
    });

    await expect(
      arranged.handler.handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
        dedupeKey: "dk-scope-missing-single",
      })
    ).rejects.toBe(SCOPE_MISSING);

    expect(arranged.resolveCalls).toStrictEqual([
      { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
    ]);
    expect(arranged.logs).toEqual(publishLogsAfterFailedLookup("single", SCOPE_MISSING_TRAIL));
    expect(await readFailureCounters(arranged.metricsRegistry)).toEqual(
      failureCountersAfterFailedLookup("single", SCOPE_MISSING_TRAIL)
    );
    expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
      [
        {
          err: SCOPE_MISSING,
          dedupeKey: "dk-scope-missing-single",
          provider: "x",
          channelId: CHANNEL_ID,
        },
        "Worker job error",
      ],
    ]);
    expect(arranged.publish).not.toHaveBeenCalled();
    expect(arranged.publishThread).not.toHaveBeenCalled();
    expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
  });

  it.each(FAILED_LOOKUPS)(
    "on the single-post path rejects with the failure itself after a row with its code and the credentials_lookup_failed metrics, calling no provider, when the lookup fails with $code",
    async ({ code, failure }) => {
      const arranged = arrangeFailedLookup(failure, {
        type: "single",
        content: createTestRenderedPost(),
      });

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-failed-lookup-single",
        })
      ).rejects.toBe(failure);

      expect(arranged.resolveCalls).toStrictEqual([
        { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      ]);
      expect(arranged.logs).toEqual(
        publishLogsAfterFailedLookup("single", failedLookupTrail(code))
      );
      expect(await readFailureCounters(arranged.metricsRegistry)).toEqual(
        failureCountersAfterFailedLookup("single", failedLookupTrail(code))
      );
      expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
        [
          {
            err: failure,
            dedupeKey: "dk-failed-lookup-single",
            provider: "x",
            channelId: CHANNEL_ID,
          },
          "Worker job error",
        ],
      ]);
      expect(arranged.publish).not.toHaveBeenCalled();
      expect(arranged.publishThread).not.toHaveBeenCalled();
      expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
    }
  );

  it.each([NOT_FOUND].map((failure) => ({ code: failure.code, failure })))(
    "on the single-post path rejects with AUTH after an AUTH row and the auth_error metrics, calling no provider, when the lookup fails with $code",
    async ({ failure }) => {
      const arranged = arrangeFailedLookup(failure, {
        type: "single",
        content: createTestRenderedPost(),
      });

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-lookup-single",
        })
      ).rejects.toThrow(/^AUTH$/);

      expect(arranged.resolveCalls).toStrictEqual([
        { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      ]);
      expect(arranged.logs).toEqual([
        {
          status: "RUNNING",
          payload: {
            contentType: "single",
            needsThreading: false,
            correlationId: expect.any(String),
          },
        },
        { status: "ERR", payload: { error: "AUTH", correlationId: expect.any(String) } },
      ]);
      expect(await readFailureCounters(arranged.metricsRegistry)).toEqual({
        worker_publish_errors_total: [
          {
            labels: {
              provider: "x",
              content_type: "single",
              error_type: "auth_error",
              channel_id: CHANNEL_ID,
            },
            value: 1,
          },
        ],
        worker_errors_by_type_total: [
          {
            labels: { component: "publisher", error_type: "auth_error", recoverable: "true" },
            value: 1,
          },
          {
            labels: { component: "worker", error_type: "job_failed", recoverable: "true" },
            value: 1,
          },
        ],
        omnipost_posts_publish_failed_total: [{ labels: {}, value: 1 }],
        omnipost_provider_publish_failure_total: [{ labels: { provider: "x" }, value: 1 }],
        worker_jobs_failed_total: [{ labels: { error_category: "processing_error" }, value: 1 }],
        worker_thread_errors_total: [],
      });
      expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
        [
          {
            err: new Error("AUTH"),
            dedupeKey: "dk-lookup-single",
            provider: "x",
            channelId: CHANNEL_ID,
          },
          "Worker job error",
        ],
      ]);
      expect(arranged.publish).not.toHaveBeenCalled();
      expect(arranged.publishThread).not.toHaveBeenCalled();
      expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
    }
  );

  it.each(EVERY_LOOKUP_FAILURE)(
    "on the thread path rejects as the single-post path does, after its tweets are recorded, with the same row and metrics under content_type thread, calling no provider, when the lookup fails with $code",
    async ({ failure, trail, rejection }) => {
      const plan = createTestThreadPlan();
      const arranged = arrangeFailedLookup(failure, { type: "thread", content: plan });

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-lookup-thread",
        })
      ).rejects.toStrictEqual(rejection);

      expect(arranged.resolveCalls).toStrictEqual([
        { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      ]);
      expect(arranged.logs).toEqual(publishLogsAfterFailedLookup("thread", trail));
      expect(arranged.repo.createThread.mock.calls).toEqual([
        [{ postId: POST_ID, strategy: "AUTO" }, PAYLOAD_ACCOUNT_ID],
      ]);
      expect(plan.tweets.length).toBeGreaterThan(0);
      expect(arranged.repo.createTweet).toHaveBeenCalledTimes(plan.tweets.length);
      expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
      expect(await readFailureCounters(arranged.metricsRegistry)).toEqual(
        failureCountersAfterFailedLookup("thread", trail)
      );
      expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
        [
          { err: rejection, dedupeKey: "dk-lookup-thread", provider: "x", channelId: CHANNEL_ID },
          "Worker job error",
        ],
      ]);
      expect(arranged.publishThread).not.toHaveBeenCalled();
      expect(arranged.publish).not.toHaveBeenCalled();
    }
  );

  it.each(EVERY_LOOKUP_FAILURE)(
    "on the thread path ends the thread, publish and provider-request timers it started, so worker_threads_in_progress is back where it was, when the lookup fails with $code",
    async ({ failure }) => {
      const arranged = arrangeFailedLookup(failure, {
        type: "thread",
        content: createTestThreadPlan(),
      });
      const inProgressBefore = await readCounter(
        arranged.metricsRegistry,
        "worker_threads_in_progress"
      );

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-lookup-thread-timers",
        })
      ).rejects.toThrow();

      expect(inProgressBefore).toEqual([]);
      expect(await readTimers(arranged.metricsRegistry)).toEqual({
        threadsInProgress: [{ labels: { provider: "x" }, value: 0 }],
        publishDuration: [{ labels: { provider: "x", content_type: "thread" }, value: 1 }],
        threadDuration: [{ labels: {}, value: 1 }],
        providerRequestDuration: [
          { labels: { provider: "x", operation: "publish_thread", status: "error" }, value: 1 },
        ],
      });
    }
  );

  it("on the thread path ends every timer it started and calls no provider, rejecting with the write's own error, when the failure row of a failed lookup cannot be written", async () => {
    const rowWriteFailure = new Error("Connection terminated unexpectedly");
    const arranged = arrangeFailedLookup(
      RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED),
      { type: "thread", content: createTestThreadPlan() },
      rowWriteFailure
    );
    const inProgressBefore = await readCounter(
      arranged.metricsRegistry,
      "worker_threads_in_progress"
    );

    await expect(
      arranged.handler.handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
        dedupeKey: "dk-lookup-thread-row-write",
      })
    ).rejects.toBe(rowWriteFailure);

    expect(inProgressBefore).toEqual([]);
    expect(await readTimers(arranged.metricsRegistry)).toEqual({
      threadsInProgress: [{ labels: { provider: "x" }, value: 0 }],
      publishDuration: [{ labels: { provider: "x", content_type: "thread" }, value: 1 }],
      threadDuration: [{ labels: {}, value: 1 }],
      providerRequestDuration: [
        { labels: { provider: "x", operation: "publish_thread", status: "error" }, value: 1 },
      ],
    });
    expect(arranged.publishThread).not.toHaveBeenCalled();
    expect(arranged.publish).not.toHaveBeenCalled();
  });

  it.each(EVERY_LOOKUP_FAILURE)(
    "on the single-post path ends the publish and provider-request timers it started when the lookup fails with $code",
    async ({ failure }) => {
      const arranged = arrangeFailedLookup(failure, {
        type: "single",
        content: createTestRenderedPost(),
      });

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-lookup-single-timers",
        })
      ).rejects.toThrow();

      expect(await readTimers(arranged.metricsRegistry)).toEqual({
        threadsInProgress: [],
        publishDuration: [{ labels: { provider: "x", content_type: "single" }, value: 1 }],
        threadDuration: [],
        providerRequestDuration: [
          { labels: { provider: "x", operation: "publish", status: "error" }, value: 1 },
        ],
      });
    }
  );

  it("on the single-post path ends every timer it started and calls no provider, rejecting with the write's own error, when the failure row of a failed lookup cannot be written", async () => {
    const rowWriteFailure = new Error("Connection terminated unexpectedly");
    const arranged = arrangeFailedLookup(
      RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED),
      { type: "single", content: createTestRenderedPost() },
      rowWriteFailure
    );

    await expect(
      arranged.handler.handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
        dedupeKey: "dk-lookup-single-row-write",
      })
    ).rejects.toBe(rowWriteFailure);

    expect(await readTimers(arranged.metricsRegistry)).toEqual({
      threadsInProgress: [],
      publishDuration: [{ labels: { provider: "x", content_type: "single" }, value: 1 }],
      threadDuration: [],
      providerRequestDuration: [
        { labels: { provider: "x", operation: "publish", status: "error" }, value: 1 },
      ],
    });
    expect(arranged.publish).not.toHaveBeenCalled();
    expect(arranged.publishThread).not.toHaveBeenCalled();
  });
});
