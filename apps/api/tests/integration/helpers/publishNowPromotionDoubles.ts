/**
 * @file publishNowPromotionDoubles.ts
 * @description The two deliberate doubles the publish-now promotion proof
 *   installs into an otherwise real composition, kept apart from
 *   `publishNowPromotionHarness.ts` so the harness reads as the composition
 *   and this file reads as the exhaustive list of what is NOT production.
 *
 *   `RecordingQueue` exists because the total-success path has to be reached
 *   without a BullMQ worker: reporting every job completed is what lets the
 *   wait step settle, and recording each enqueue is what makes "the rejected
 *   second start enqueued nothing" a direct observation instead of a poll over
 *   queue retention.
 *
 *   `ThrowingOutboxWriter` exists because the all-or-nothing case needs a
 *   failure the database cannot raise for it: a database-level error aborts the
 *   transaction by itself and would prove nothing about the seam, so the
 *   failure has to be raised on the JS side, between the row update and the
 *   commit — exactly the case the Result-aware Unit of Work exists for.
 *
 *   Anything else either scenario touches is the production object.
 *
 * @layer infrastructure
 */

import type { QueueJob, QueuePort } from "@ports/core";
import { ok } from "@shared/types";
import type { OutboxWriter } from "@core/domain/repositories/OutboxWriter.js";

/** One job the saga asked the queue to run. */
interface RecordedJob {
  dedupeKey: string;
  postId: string;
  channelId: string;
}

/**
 * A queue that records what was enqueued and reports every job as completed.
 *
 * Reporting completion is what puts the saga on the total-success path without
 * a worker; recording is what makes "the rejected second start enqueued
 * nothing" a direct observation instead of a poll over BullMQ retention.
 */
export class RecordingQueue implements QueuePort {
  readonly jobs: RecordedJob[] = [];

  /**
   * @method enqueue
   * @description Records the job's post and Channel and answers its dedupe key as the job id.
   * @param job - The job the saga enqueues
   * @returns The job's dedupe key
   */
  async enqueue(job: QueueJob) {
    const payload = job.payload as { postId?: unknown; channelId?: unknown };
    this.jobs.push({
      dedupeKey: job.dedupeKey,
      postId: String(payload.postId),
      channelId: String(payload.channelId),
    });
    return ok(job.dedupeKey);
  }

  /**
   * @method enqueueBulk
   * @description Records each job through `enqueue`, in order.
   * @param jobs - The jobs to record
   * @returns The dedupe keys of the recorded jobs
   */
  async enqueueBulk(jobs: QueueJob[]) {
    const ids: string[] = [];
    for (const job of jobs) {
      const result = await this.enqueue(job);
      if (result.ok) ids.push(result.value);
    }
    return ok(ids);
  }

  /**
   * @method health
   * @description Reports a connected queue with one consumer and no job in any state.
   * @returns The fixed health reading
   */
  async health() {
    return ok({ connected: true, waiting: 0, active: 0, completed: 0, failed: 0, consumers: 1 });
  }

  /**
   * @method getJobStates
   * @description Reports every asked job as completed.
   * @param jobIds - The ids of the jobs asked about
   * @returns The aggregate with every job completed
   */
  async getJobStates(jobIds: string[]) {
    return ok({ completed: jobIds.length, failed: 0, pending: 0 });
  }

  /**
   * @method countFor
   * @description Counts the publish jobs enqueued for one post, across every start.
   * @param postId - The post whose jobs are counted
   * @returns The number of recorded jobs of that post
   */
  countFor(postId: string): number {
    return this.jobs.filter((job) => job.postId === postId).length;
  }
}

/**
 * An outbox writer that fails AFTER the row update inside the same transaction.
 *
 * A database-level failure aborts the transaction on its own, so it could prove
 * nothing about the seam. Only a JS-side failure raised between two statements
 * reaches the case the Result-aware Unit of Work exists for.
 */
export class ThrowingOutboxWriter implements OutboxWriter {
  /**
   * @method writeEvents
   * @description Fails on every call, as an outbox that is unavailable.
   * @returns Never: it always rejects
   */
  async writeEvents(): Promise<void> {
    throw new Error("outbox unavailable: injected JS-side failure after the row update");
  }
}
