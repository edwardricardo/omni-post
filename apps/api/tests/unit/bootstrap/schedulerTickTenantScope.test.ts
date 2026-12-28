/**
 * @file schedulerTickTenantScope.test.ts
 * @description The recurring tasks of the API process, run one at a time through a scheduler that
 *   arms no timer: which tasks exist and how often each runs, the tenant scope each one runs under,
 *   the work it starts, and what it reports when that work fails.
 *
 *   The scope is the part nothing else notices. Every task sweeps across accounts, so its first
 *   read of a tenant-scoped model raises `TenantContextMissingError` when no scope is bound; the use
 *   case turns that into an `err(...)`, the task reports a warning, and the sweep stops happening
 *   in a healthy process.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";
import { err, ok, type Result } from "@shared/types";
import {
  registerRecurringTasks,
  type RecurringTaskDeps,
} from "../../../src/bootstrap/recurringTasks.js";
import { getSystemContext } from "../../../src/security/tenantContext.js";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** One call a task made: the work it started, what it passed, and the scope it ran under. */
interface Sweep {
  readonly work: string;
  readonly input: unknown;
  readonly scope: string | undefined;
}

const scheduler = new NoopBackgroundTaskScheduler();
const logger = { info: vi.fn(), warn: vi.fn() };
let sweeps: Sweep[] = [];

/** What the work of the tasks does when a test starts it: `answer` where it can fail, or a raise. */
interface Outcome {
  readonly answer?: Result<object, Error>;
  readonly raise?: Error;
}

/** Builds the work the tasks start; every call is recorded with the scope it was made under. */
function makeDeps({ answer = ok({}), raise }: Outcome = {}): RecurringTaskDeps {
  const record = async <T>(work: string, input: unknown, value: T): Promise<T> => {
    sweeps.push({ work, input, scope: getSystemContext()?.reason });
    if (raise !== undefined) throw raise;
    return value;
  };
  const useCase = (work: string) => ({
    execute: (input: unknown) => record(work, input, answer),
  });
  return {
    scheduler,
    logger,
    dataRetention: { runRetentionCleanup: () => record("dataRetention", undefined, undefined) },
    deletionRecordDegrader: {
      degrade: () =>
        record("deletionRecordDegrader", undefined, { degraded: 3, flagged: 2, failed: 1 }),
    },
    subscriptions: { processAutoRenewals: () => record("subscriptions", undefined, answer) },
    dispatchInboxSync: useCase("dispatchInboxSync"),
    dispatchMentionSearch: useCase("dispatchMentionSearch"),
    dispatchAnalyticsIngestion: useCase("dispatchAnalyticsIngestion"),
    dispatchDetectRepurpose: useCase("dispatchDetectRepurpose"),
    dispatchDetectTrends: useCase("dispatchDetectTrends"),
  };
}

/** Every task: its id, its interval, the work it starts and what it passes. */
const TASKS: readonly [string, number, string, unknown][] = [
  ["data-retention-cleanup", DAY_MS, "dataRetention", undefined],
  ["deletion-record-degrader", DAY_MS, "deletionRecordDegrader", undefined],
  ["auto-renewal", DAY_MS, "subscriptions", undefined],
  ["inbox-sync-dispatch", 30 * MINUTE_MS, "dispatchInboxSync", {}],
  ["mention-search-dispatch", 30 * MINUTE_MS, "dispatchMentionSearch", {}],
  [
    "mention-reconcile-dispatch",
    12 * HOUR_MS,
    "dispatchMentionSearch",
    { lookbackMs: 48 * HOUR_MS },
  ],
  ["analytics-ingest-dispatch", 6 * HOUR_MS, "dispatchAnalyticsIngestion", {}],
  ["detect-repurpose-dispatch", DAY_MS, "dispatchDetectRepurpose", {}],
  ["trend-radar-dispatch", DAY_MS, "dispatchDetectTrends", {}],
];

/** The tasks whose work answers a `Result`, with the warning each one writes on a failure. */
const WARNINGS: readonly [string, string][] = [
  ["auto-renewal", "Auto-renewal processing failed"],
  ["inbox-sync-dispatch", "Inbox sync dispatch failed"],
  ["mention-search-dispatch", "Mention search dispatch failed"],
  ["mention-reconcile-dispatch", "Mention reconcile dispatch failed"],
  ["analytics-ingest-dispatch", "Analytics ingest dispatch failed"],
  ["detect-repurpose-dispatch", "Detect repurpose dispatch failed"],
  ["trend-radar-dispatch", "Trend radar dispatch failed"],
];

describe("the recurring tasks of the API process", () => {
  beforeEach(async () => {
    await scheduler.shutdownAll();
    vi.clearAllMocks();
    sweeps = [];
  });

  it("registers each task once, at its interval, with no option, and no other", () => {
    registerRecurringTasks(makeDeps());

    const registered = scheduler
      .getActiveTasks()
      .map((id) => scheduler.getTaskMetadata(id))
      .map((task) => [task?.id, task?.intervalMs, task?.options]);
    expect(registered).toEqual(TASKS.map(([id, intervalMs]) => [id, intervalMs, undefined]));
  });

  it.each(TASKS)(
    "runs %s under a system scope that names it and starts its own work",
    async (id, _intervalMs, work, input) => {
      registerRecurringTasks(makeDeps());

      await scheduler.triggerTask(id);

      expect(sweeps).toEqual([{ work, input, scope: `system:${id}` }]);
    }
  );

  it("leaves no system scope bound once a task ends", async () => {
    registerRecurringTasks(makeDeps());

    await scheduler.triggerTask("auto-renewal");

    expect(getSystemContext()).toBeUndefined();
  });

  it.each(WARNINGS)("reports the error when the work of %s fails", async (id, message) => {
    const error = new Error("the sweep could not read its accounts");
    registerRecurringTasks(makeDeps({ answer: err(error) }));

    await scheduler.triggerTask(id);

    expect(logger.warn.mock.calls).toEqual([[{ err: error }, message]]);
  });

  it.each(WARNINGS)("writes no warning when the work of %s succeeds", async (id) => {
    registerRecurringTasks(makeDeps());

    await scheduler.triggerTask(id);

    expect(logger.warn.mock.calls).toEqual([]);
  });

  it("reports how many deletion records it degraded, flagged and failed", async () => {
    registerRecurringTasks(makeDeps());

    await scheduler.triggerTask("deletion-record-degrader");

    expect(logger.info.mock.calls).toEqual([
      [{ degraded: 3, flagged: 2, failed: 1 }, "DeletionRecord degradation tick finished"],
    ]);
  });

  it.each(TASKS)("hands the scheduler the error the work of %s raises", async (id) => {
    const raise = new Error("the database is gone");
    registerRecurringTasks(makeDeps({ raise }));

    await expect(scheduler.triggerTask(id)).rejects.toBe(raise);
  });
});
