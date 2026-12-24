/**
 * @file dead-letter-queue-adapter.ts
 * @description `DeadLetterQueuePort` adapter implementation backed by
 *              BullMQ. `archive` wraps the canonical `DeadLetterEntry`
 *              shape into the BullMQ job payload of the configured DLQ
 *              queue.
 * @layer infrastructure
 */
import { err, type Result } from "@shared/types";
import type { DeadLetterEntry, DeadLetterQueuePort, QueuePortRegistry } from "@ports/core";
import { QUEUE_NAMES, type QueueName } from "./constants.js";

export interface BullMQDeadLetterQueueAdapterOptions {
  registry: QueuePortRegistry;
  /** DLQ name. Defaults to `QUEUE_NAMES.DEAD_LETTER_QUEUE`. */
  dlqName?: QueueName;
}

export class BullMQDeadLetterQueueAdapter implements DeadLetterQueuePort {
  private readonly registry: QueuePortRegistry;
  private readonly dlqName: QueueName;

  constructor(options: BullMQDeadLetterQueueAdapterOptions) {
    this.registry = options.registry;
    this.dlqName = options.dlqName ?? QUEUE_NAMES.DEAD_LETTER_QUEUE;
  }

  /**
   * @method archive
   * @description Enqueues an exhausted job's snapshot on the DLQ queue. The dedupe key is the
   *   original job id, or a generated one when the entry carries none.
   * @param entry - The failed job, its failure and its metadata
   * @returns The DLQ job id; VALIDATION_ERROR when the entry names no original queue or no failure
   *   reason, or the error the queue answers
   */
  async archive(
    entry: DeadLetterEntry
  ): Promise<Result<string, "CONNECTION_ERROR" | "VALIDATION_ERROR">> {
    if (!entry.originalQueueName || !entry.failure?.reason) {
      return err("VALIDATION_ERROR");
    }
    const port = this.registry.forQueue(this.dlqName);
    const dedupeKey =
      entry.originalJobId ??
      `dlq-${entry.originalQueueName}-${entry.failure.failedAt.getTime()}-${Math.random().toString(36).slice(2, 10)}`;
    return port.enqueue({
      dedupeKey,
      payload: serializeEntry(entry),
    });
  }
}

function serializeEntry(entry: DeadLetterEntry): Record<string, unknown> {
  return {
    originalJobId: entry.originalJobId,
    originalQueueName: entry.originalQueueName,
    originalJobName: entry.originalJobName,
    payload: entry.payload,
    failure: {
      reason: entry.failure.reason,
      stacktrace: entry.failure.stacktrace,
      attemptsMade: entry.failure.attemptsMade,
      failedAt: entry.failure.failedAt.toISOString(),
      errorType: entry.failure.errorType,
    },
    metadata: {
      movedAt: entry.metadata.movedAt.toISOString(),
      sourceWorker: entry.metadata.sourceWorker,
      tags: entry.metadata.tags,
    },
  };
}
