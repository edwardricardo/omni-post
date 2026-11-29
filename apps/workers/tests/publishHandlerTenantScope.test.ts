/**
 * @file publishHandlerTenantScope.test.ts
 * @description Unit tests for how a publish job acquires its tenant scope.
 *   Four branches, each with a distinct operational meaning:
 *     - the payload carries `accountId` (steady state) — no owner lookup, and
 *       the provenance counter records `payload`;
 *     - the payload omits it (job enqueued before the field existed) — the
 *       deploy-compat owner fallback resolves it, logs a WARN and records
 *       `fallback`, so "remove the fallback once no pre-deploy jobs remain" is
 *       actually verifiable;
 *     - the channel is gone — a TERMINAL condition that must still leave the
 *       same audit trail every other publish failure leaves (an ERR
 *       `publish_log` row + a publish error metric);
 *     - the owner lookup itself failed (transient DB fault) — must NOT be
 *       reported as an auth failure, or a database blip is escalated to
 *       operators as a credential problem.
 *   And, once the scope is known, what a job does when its credential lookup
 *   fails, on the single-post path and on the thread path alike: an unreadable
 *   envelope and a failed lookup reject with the registered error after a row
 *   and metrics of their own, and credentials that are not found end the job as
 *   `AUTH`; the thread path ends the timers it started.
 * @layer infrastructure
 */

import { describe, it, beforeEach, vi, expect } from "vitest";
import type pino from "pino";
import {
  COMMON_ERRORS,
  CREDENTIALS_ERRORS,
  RegisteredError,
  err,
  type RenderedContent,
  type Result,
} from "@shared/types";
import { PublishHandler } from "../src/publishHandler.js";
import type { PublishProvider, PublishRepo } from "../src/publishHandlerTypes.js";
import type { WorkerMetrics } from "../src/metrics/workerMetrics.js";
import {
  createMockProvider,
  createMockRepo,
  createMockProviderRegistry,
  createMockInstrumentation,
  createMockDatabaseInstrumentation,
  createMockBusinessKPITracker,
  createTestDeps,
  createTestPublishReceipt,
  createTestRenderedPost,
  createTestThreadPlan,
  createTestThreadReceipt,
  createTestWorkerMetrics,
} from "./setup.js";

const CHANNEL_ID = "ch-1";
const POST_ID = "post-001";
const OWNER_ACCOUNT_ID = "acct-owner";
const PAYLOAD_ACCOUNT_ID = "acct-payload";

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

/** Publish-log rows the handler wrote, in order. */
interface LoggedPublish {
  status: string;
  payload: Record<string, unknown>;
}

function createRecordingRepo(ownerResult: Result<string | null, string>): {
  repo: PublishRepo;
  logs: LoggedPublish[];
  ownerLookups: string[];
} {
  const base = createMockRepo();
  const logs: LoggedPublish[] = [];
  const ownerLookups: string[] = [];
  const repo: PublishRepo = {
    ...base,
    logPublish: async (input) => {
      logs.push({ status: input.status, payload: input.payload });
      return { ok: true, value: {} };
    },
    getChannelOwnerAccountId: async (channelId) => {
      ownerLookups.push(channelId);
      return ownerResult;
    },
  };
  return { repo, logs, ownerLookups };
}

/** Credentials the provider actually received, keyed by resolve() call. */
function buildHandler(
  repo: PublishRepo,
  logger: pino.Logger,
  workerMetrics: WorkerMetrics,
  resolveCalls: Array<{ channelId: string; accountId: string }>
): PublishHandler {
  return new PublishHandler({
    repo,
    providerRegistry: createMockProviderRegistry(),
    credentialResolver: {
      resolve: async (channelId: string, accountId: string) => {
        resolveCalls.push({ channelId, accountId });
        return { ok: true, value: { accessToken: "test-token" } };
      },
    },
    workerMetrics,
    logger,
    instrumentation: createMockInstrumentation(),
    databaseInstrumentation: createMockDatabaseInstrumentation(),
    businessKPITracker: createMockBusinessKPITracker(),
  });
}

async function readCounter(
  workerMetrics: WorkerMetrics,
  name: string
): Promise<Array<{ labels: Record<string, string | number>; value: number }>> {
  const snapshot = await workerMetrics.getRegistry().getMetricsAsJSON();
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
function failureCountersAfterFailedLookup(contentType: "single" | "thread", trail: ExpectedTrail) {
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
  workerMetrics: WorkerMetrics,
  name: string
): Promise<Array<{ labels: Record<string, string | number>; value: number }>> {
  const snapshot = await workerMetrics.getRegistry().getMetricsAsJSON();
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
async function readTimers(workerMetrics: WorkerMetrics) {
  return {
    threadsInProgress: await readCounter(workerMetrics, "worker_threads_in_progress"),
    publishDuration: await readObservationCounts(workerMetrics, "worker_publish_duration_seconds"),
    threadDuration: await readObservationCounts(workerMetrics, "worker_thread_duration_seconds"),
    providerRequestDuration: await readObservationCounts(
      workerMetrics,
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
  workerMetrics: WorkerMetrics
): Promise<Record<string, Awaited<ReturnType<typeof readCounter>>>> {
  const read = await Promise.all(
    FAILURE_COUNTERS.map(async (name) => [name, await readCounter(workerMetrics, name)] as const)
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
  const recording = createRecordingRepo({ ok: true, value: OWNER_ACCOUNT_ID });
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
  const workerMetrics = createTestWorkerMetrics();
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
      workerMetrics,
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
    workerMetrics,
  };
}

describe("PublishHandler — publish job tenant scope", () => {
  let workerMetrics: WorkerMetrics;
  let resolveCalls: Array<{ channelId: string; accountId: string }>;

  beforeEach(() => {
    vi.clearAllMocks();
    workerMetrics = createTestWorkerMetrics();
    resolveCalls = [];
  });

  describe("payload carries the tenant", () => {
    it("uses it directly, never consults the owner fallback, and records source=payload", async () => {
      const { logger, warns } = createRecordingLogger();
      const { repo, ownerLookups } = createRecordingRepo({ ok: true, value: OWNER_ACCOUNT_ID });

      await buildHandler(repo, logger, workerMetrics, resolveCalls).handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
        dedupeKey: "dk-payload",
      });

      expect(resolveCalls).toStrictEqual([
        { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      ]);
      expect(ownerLookups).toStrictEqual([]);
      expect(warns).toStrictEqual([]);
      expect(
        await readCounter(workerMetrics, "worker_publish_job_account_id_source_total")
      ).toEqual([{ labels: { source: "payload" }, value: 1 }]);
    });
  });

  describe("legacy payload without a tenant", () => {
    it("resolves the channel owner, WARNs, and records source=fallback", async () => {
      const { logger, warns } = createRecordingLogger();
      const { repo, ownerLookups } = createRecordingRepo({ ok: true, value: OWNER_ACCOUNT_ID });

      await buildHandler(repo, logger, workerMetrics, resolveCalls).handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID },
        dedupeKey: "dk-legacy",
      });

      expect(ownerLookups).toStrictEqual([CHANNEL_ID]);
      expect(resolveCalls).toStrictEqual([{ channelId: CHANNEL_ID, accountId: OWNER_ACCOUNT_ID }]);
      // Without this WARN the fallback's removal condition is unobservable.
      expect(warns.length).toBe(1);
      expect(warns[0]?.context).toMatchObject({ channelId: CHANNEL_ID });
      expect(
        await readCounter(workerMetrics, "worker_publish_job_account_id_source_total")
      ).toEqual([{ labels: { source: "fallback" }, value: 1 }]);
    });
  });

  describe("channel gone between enqueue and run", () => {
    it("fails terminally with an ERR publish_log row and a channel_not_found error metric", async () => {
      const { logger } = createRecordingLogger();
      const { repo, logs } = createRecordingRepo({ ok: true, value: null });

      await expect(
        buildHandler(repo, logger, workerMetrics, resolveCalls).handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID },
          dedupeKey: "dk-missing",
        })
      ).rejects.toThrow(/CHANNEL_NOT_FOUND/);

      // The failure happens before the RUNNING log, so without an explicit
      // audit row the post would silently never publish.
      const errLogs = logs.filter((entry) => entry.status === "ERR");
      expect(errLogs.length).toBe(1);
      expect(errLogs[0]?.payload).toMatchObject({ error: "CHANNEL_NOT_FOUND" });

      const publishErrors = await readCounter(workerMetrics, "worker_publish_errors_total");
      expect(publishErrors.length).toBe(1);
      expect(publishErrors[0]?.labels).toMatchObject({ error_type: "channel_not_found" });
      expect(resolveCalls).toStrictEqual([]);
    });
  });

  describe("owner lookup fails with a database fault", () => {
    it("does NOT report AUTH and records an infrastructure error metric", async () => {
      const { logger } = createRecordingLogger();
      const { repo, logs } = createRecordingRepo({ ok: false, error: "DATABASE_ERROR" });

      await expect(
        buildHandler(repo, logger, workerMetrics, resolveCalls).handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID },
          dedupeKey: "dk-dberr",
        })
      ).rejects.toThrow(/TENANT_SCOPE_LOOKUP_FAILED/);

      // A transient DB blip reported as "auth_error" sends operators to rotate
      // credentials for a problem that has nothing to do with credentials.
      const errLogs = logs.filter((entry) => entry.status === "ERR");
      expect(errLogs.length).toBe(1);
      expect(errLogs[0]?.payload.error).not.toBe("AUTH");

      const publishErrors = await readCounter(workerMetrics, "worker_publish_errors_total");
      expect(publishErrors.length).toBe(1);
      expect(publishErrors[0]?.labels).toMatchObject({ error_type: "database_error" });
    });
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
    expect(await readFailureCounters(arranged.workerMetrics)).toEqual(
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
    expect(await readFailureCounters(arranged.workerMetrics)).toEqual(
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
      expect(await readFailureCounters(arranged.workerMetrics)).toEqual(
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
      expect(await readFailureCounters(arranged.workerMetrics)).toEqual({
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
        [{ postId: POST_ID, strategy: "AUTO" }],
      ]);
      expect(plan.tweets.length).toBeGreaterThan(0);
      expect(arranged.repo.createTweet).toHaveBeenCalledTimes(plan.tweets.length);
      expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
      expect(await readFailureCounters(arranged.workerMetrics)).toEqual(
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
        arranged.workerMetrics,
        "worker_threads_in_progress"
      );

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-lookup-thread-timers",
        })
      ).rejects.toThrow();

      expect(inProgressBefore).toEqual([]);
      expect(await readTimers(arranged.workerMetrics)).toEqual({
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
      arranged.workerMetrics,
      "worker_threads_in_progress"
    );

    await expect(
      arranged.handler.handleJob({
        payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
        dedupeKey: "dk-lookup-thread-row-write",
      })
    ).rejects.toBe(rowWriteFailure);

    expect(inProgressBefore).toEqual([]);
    expect(await readTimers(arranged.workerMetrics)).toEqual({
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

      expect(await readTimers(arranged.workerMetrics)).toEqual({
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

    expect(await readTimers(arranged.workerMetrics)).toEqual({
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
