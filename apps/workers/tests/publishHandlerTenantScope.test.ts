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
 *   fails: on the single-post path and on the thread path, whichever
 *   registered code the failure carries, the job ends as it always has.
 * @layer infrastructure
 */

import { describe, it, beforeEach, vi, expect } from "vitest";
import type pino from "pino";
import {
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

/** One failure of each code the credential lookup can answer, as the resolver passes it on. */
const LOOKUP_FAILURES = [
  RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE, { keyVersion: 7 }),
  RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED),
  RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_SCOPE_MISSING),
  RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_NOT_FOUND),
].map((failure) => ({ code: failure.code, failure }));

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
 * could make recorded.
 */
function arrangeFailedLookup(failure: RegisteredError, rendered: RenderedContent) {
  const { logger } = createRecordingLogger();
  const recording = createRecordingRepo({ ok: true, value: OWNER_ACCOUNT_ID });
  const repo = {
    ...recording.repo,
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

// The handler does not read the code a failed lookup carries: every failure, the one a retry may
// pass included, ends the job as AUTH. The two paths differ in what they leave behind: the
// single-post path writes a failure row and counts the failure before it rejects, and the thread
// path rejects after its tweets are recorded, with no failure row and no publish error metric.
// These cases hold what each path does for each code as it is, so that a change to any of them is
// a deliberate one.
describe("PublishHandler — a failed credential lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it.each(LOOKUP_FAILURES)(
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
          { err: new Error("AUTH"), dedupeKey: "dk-lookup-single", provider: "x" },
          "Worker job error",
        ],
      ]);
      expect(arranged.publish).not.toHaveBeenCalled();
      expect(arranged.publishThread).not.toHaveBeenCalled();
      expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
    }
  );

  it.each(LOOKUP_FAILURES)(
    "on the thread path rejects with AUTH after its tweets are recorded, with no ERR row and no publish error metric, calling no provider, when the lookup fails with $code",
    async ({ failure }) => {
      const plan = createTestThreadPlan();
      const arranged = arrangeFailedLookup(failure, { type: "thread", content: plan });

      await expect(
        arranged.handler.handleJob({
          payload: { postId: POST_ID, channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
          dedupeKey: "dk-lookup-thread",
        })
      ).rejects.toThrow(/^AUTH$/);

      expect(arranged.resolveCalls).toStrictEqual([
        { channelId: CHANNEL_ID, accountId: PAYLOAD_ACCOUNT_ID },
      ]);
      expect(arranged.logs).toEqual([
        {
          status: "RUNNING",
          payload: {
            contentType: "thread",
            needsThreading: true,
            correlationId: expect.any(String),
          },
        },
      ]);
      expect(arranged.repo.createThread.mock.calls).toEqual([
        [{ postId: POST_ID, strategy: "AUTO" }],
      ]);
      expect(arranged.repo.createTweet).toHaveBeenCalledTimes(plan.tweets.length);
      expect(arranged.repo.updateTweet).not.toHaveBeenCalled();
      expect(await readFailureCounters(arranged.workerMetrics)).toEqual({
        worker_publish_errors_total: [],
        worker_errors_by_type_total: [
          {
            labels: { component: "worker", error_type: "job_failed", recoverable: "true" },
            value: 1,
          },
        ],
        omnipost_posts_publish_failed_total: [{ labels: {}, value: 0 }],
        omnipost_provider_publish_failure_total: [],
        worker_jobs_failed_total: [{ labels: { error_category: "processing_error" }, value: 1 }],
        worker_thread_errors_total: [],
      });
      expect(vi.mocked(arranged.logger.error).mock.calls).toEqual([
        [
          { err: new Error("AUTH"), dedupeKey: "dk-lookup-thread", provider: "x" },
          "Worker job error",
        ],
      ]);
      expect(arranged.publishThread).not.toHaveBeenCalled();
      expect(arranged.publish).not.toHaveBeenCalled();
    }
  );
});
