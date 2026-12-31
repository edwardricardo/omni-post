/**
 * @file recurringTasks.ts
 * @description The recurring tasks the API process runs on the shared scheduler: retention,
 *   renewal, and the dispatchers that enqueue one job per channel or account.
 *
 *   Every task sweeps ACROSS accounts: the clock starts it, not a request, so there is no tenant
 *   context to inherit and the accounts it must visit are the ones it is about to discover.
 *   `withSystemContext(reason)` declares that to the tenant guard. Without it the task's first read
 *   of a tenant-scoped model raises `TenantContextMissingError`, the use case turns it into an
 *   `err(...)`, and the sweep stops happening with a warning as its only trace. {@link registerSweep}
 *   binds the scope for all of them and names it after the task, so no task can go without one.
 * @layer infrastructure
 */
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";
import type { Logger } from "pino";
import type { DeletionRecordDegradeSummary } from "../infrastructure/retention/DeletionRecordDegrader.js";
import { withSystemContext } from "../security/tenantContext.js";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** How far back the reconciliation looks for mentions the frequent search missed. */
const RECONCILE_LOOKBACK_MS = 48 * HOUR_MS;

/** What a sweep that can fail answers; only its failure is read. */
type SweepOutcome = { readonly ok: true } | { readonly ok: false; readonly error: unknown };

/** A use case that enqueues one job per channel or account when it is given no account. */
interface Dispatcher<Input extends object = object> {
  execute(input: Input): Promise<SweepOutcome>;
}

/** What the recurring tasks run on: the scheduler, the logger and the work each task starts. */
export interface RecurringTaskDeps {
  readonly scheduler: Pick<BackgroundTaskScheduler, "register">;
  readonly logger: Pick<Logger, "info" | "warn">;
  readonly dataRetention: { runRetentionCleanup(): Promise<unknown> };
  readonly deletionRecordDegrader: { degrade(): Promise<DeletionRecordDegradeSummary> };
  readonly subscriptions: { processAutoRenewals(): Promise<SweepOutcome> };
  readonly dispatchInboxSync: Dispatcher;
  readonly dispatchMentionSearch: Dispatcher<{ lookbackMs?: number }>;
  readonly dispatchAnalyticsIngestion: Dispatcher;
  readonly dispatchDetectRepurpose: Dispatcher;
  readonly dispatchDetectTrends: Dispatcher;
}

/**
 * @description Registers every recurring task of the API process. Call it once, at start-up.
 * @param deps - The scheduler, the logger and the work each task starts.
 */
export function registerRecurringTasks(deps: RecurringTaskDeps): void {
  const { scheduler, logger } = deps;

  const registerSweep = (taskId: string, intervalMs: number, sweep: () => Promise<void>): void => {
    scheduler.register(taskId, () => withSystemContext(`system:${taskId}`, sweep), intervalMs);
  };

  const registerReportedSweep = (
    taskId: string,
    intervalMs: number,
    failure: string,
    sweep: () => Promise<SweepOutcome>
  ): void => {
    registerSweep(taskId, intervalMs, async () => {
      const result = await sweep();
      if (!result.ok) {
        logger.warn({ err: result.error }, failure);
      }
    });
  };

  registerSweep("data-retention-cleanup", DAY_MS, async () => {
    await deps.dataRetention.runRetentionCleanup();
  });

  // Stage two of the tombstone retention lifecycle. Once a DeletionRecord passes its own
  // `retainUntil`, the plaintext name it holds has outlived the lawful basis written on the row, so
  // a keyed digest replaces it: the erasure evidence survives, the personal data does not. The
  // counts are logged because a run that flagged or failed every row must be distinguishable from
  // one that found nothing to do.
  registerSweep("deletion-record-degrader", DAY_MS, async () => {
    const summary = await deps.deletionRecordDegrader.degrade();
    logger.info({ ...summary }, "DeletionRecord degradation tick finished");
  });

  // The API process is the only one that renews: a second renewer would charge a customer twice.
  registerReportedSweep("auto-renewal", DAY_MS, "Auto-renewal processing failed", () =>
    deps.subscriptions.processAutoRenewals()
  );

  // One job per active channel, consumed by the inbox-sync consumer of this process.
  registerReportedSweep("inbox-sync-dispatch", 30 * MINUTE_MS, "Inbox sync dispatch failed", () =>
    deps.dispatchInboxSync.execute({})
  );

  // A frequent pass over a recent window, and a wide one as the safety net for the mentions a
  // transient search failure missed. The workers consume both.
  registerReportedSweep(
    "mention-search-dispatch",
    30 * MINUTE_MS,
    "Mention search dispatch failed",
    () => deps.dispatchMentionSearch.execute({})
  );
  registerReportedSweep(
    "mention-reconcile-dispatch",
    12 * HOUR_MS,
    "Mention reconcile dispatch failed",
    () => deps.dispatchMentionSearch.execute({ lookbackMs: RECONCILE_LOOKBACK_MS })
  );

  // One job per active channel, consumed by the analytics consumer of this process.
  registerReportedSweep(
    "analytics-ingest-dispatch",
    6 * HOUR_MS,
    "Analytics ingest dispatch failed",
    () => deps.dispatchAnalyticsIngestion.execute({})
  );

  // One job per account with active channels.
  registerReportedSweep(
    "detect-repurpose-dispatch",
    DAY_MS,
    "Detect repurpose dispatch failed",
    () => deps.dispatchDetectRepurpose.execute({})
  );
  registerReportedSweep("trend-radar-dispatch", DAY_MS, "Trend radar dispatch failed", () =>
    deps.dispatchDetectTrends.execute({})
  );
}
