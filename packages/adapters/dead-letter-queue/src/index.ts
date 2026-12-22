/**
 * @file index.ts
 * @description Dead-letter queue manager — captures failed operations via BullMQ with their
 *              retry metadata, and reads the queue's statistics.
 * @layer infrastructure
 */
import { randomUUID } from "node:crypto";
import { ok, err, type Result } from "@shared/types";
import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { QUEUE_NAMES } from "@adapters/queue-bullmq";
import { createLogger } from "@observability/logger";

const logger = createLogger("dead-letter-queue");

export interface FailedOperation {
  id: string;
  service: string;
  operation: string;
  args: unknown[];
  context: {
    originalError: Error;
    retryCount: number;
    firstAttempt: Date;
    lastAttempt: Date;
    fallbackAttempted: boolean;
    fallbackError?: Error;
  };
  metadata: {
    userId?: string;
    requestId?: string;
    priority: "critical" | "high" | "normal" | "low";
    source: string;
  };
  status: "pending" | "retrying" | "resolved" | "abandoned";
  createdAt: Date;
  updatedAt: Date;
}

export interface DeadLetterQueueConfig {
  redisUrl: string;
  queueName?: string;
  maxRetentionDays?: number;
  batchSize?: number;
}

export class DeadLetterQueueManager {
  private redis: Redis;
  private queue: Queue;
  private config: Required<DeadLetterQueueConfig>;

  constructor(config: DeadLetterQueueConfig) {
    this.config = {
      queueName: QUEUE_NAMES.DEAD_LETTER_QUEUE,
      maxRetentionDays: 30,
      batchSize: 10,
      ...config,
    };

    this.redis = new Redis(this.config.redisUrl, {
      enableReadyCheck: false,
      maxRetriesPerRequest: null, // Required by BullMQ
      lazyConnect: true,
      // No commandTimeout is set; liveness comes from TCP keepAlive (transport-side).
      connectTimeout: 10_000,
      keepAlive: 30_000,
    });

    this.queue = new Queue(this.config.queueName, {
      connection: this.redis,
      defaultJobOptions: {
        removeOnComplete: 100, // Keep last 100 completed jobs
        removeOnFail: 500, // Keep last 500 failed jobs
        attempts: 1, // Dead letter jobs don't auto-retry
      },
    });

    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    // BullMQ's QueueBase re-emits every connection error on the Queue itself. With no listener,
    // Node's EventEmitter throws ERR_UNHANDLED_ERROR, BullMQ's
    // own `emit` override catches it and writes the error straight to `console.error` — an
    // unstructured write that escapes the logger and, under a test runner, is buffered over
    // the worker RPC channel. This listener keeps those errors on the logger.
    this.queue.on("error", (error) => {
      logger.error({ err: error, queue: this.config.queueName }, "Dead letter queue error");
    });

    this.redis.on("error", (error) => {
      logger.error(`Redis connection error in dead letter queue: ${error}`);
    });
  }

  /**
   * @method addFailedOperation
   * @description Adds a failed operation to the dead letter queue.
   * @param service - The logical service the operation belongs to.
   * @param operation - Name of the operation that failed.
   * @param args - The operation's arguments, kept for a retry.
   * @param originalError - The error the operation failed with.
   * @param context - Retry count, first attempt, fallback outcome and request metadata.
   * @returns The id of the stored operation, or `QUEUE_ERROR` when it could not be enqueued.
   */
  async addFailedOperation(
    service: string,
    operation: string,
    args: unknown[],
    originalError: Error,
    context: {
      retryCount: number;
      firstAttempt: Date;
      fallbackAttempted: boolean;
      fallbackError?: Error;
      metadata?: {
        userId?: string;
        requestId?: string;
        priority?: "critical" | "high" | "normal" | "low";
        source?: string;
      };
    }
  ): Promise<Result<string, "QUEUE_ERROR">> {
    try {
      const failedOp: FailedOperation = {
        id: randomUUID(),
        service,
        operation,
        args,
        context: {
          originalError: {
            name: originalError.name,
            message: originalError.message,
            stack: originalError.stack,
          } as Error,
          retryCount: context.retryCount,
          firstAttempt: context.firstAttempt,
          lastAttempt: new Date(),
          fallbackAttempted: context.fallbackAttempted,
          ...(context.fallbackError
            ? {
                fallbackError: {
                  name: context.fallbackError.name,
                  message: context.fallbackError.message,
                  stack: context.fallbackError.stack,
                } as Error,
              }
            : {}),
        },
        metadata: {
          ...(context.metadata?.userId ? { userId: context.metadata.userId } : {}),
          ...(context.metadata?.requestId ? { requestId: context.metadata.requestId } : {}),
          priority: context.metadata?.priority || "normal",
          source: context.metadata?.source || "unknown",
        },
        status: "pending",
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      // Calculate priority score for job ordering
      const priorityScores = { critical: 100, high: 75, normal: 50, low: 25 };
      const priority = priorityScores[failedOp.metadata.priority];

      const _job = await this.queue.add("process-failed-operation", failedOp, {
        priority,
        delay: this.calculateInitialDelay(failedOp.metadata.priority),
        jobId: failedOp.id,
      });

      logger.warn(
        `Added failed operation to dead letter queue: ${JSON.stringify({
          id: failedOp.id,
          service,
          operation,
          priority: failedOp.metadata.priority,
          retryCount: context.retryCount,
        })}`
      );

      return ok(failedOp.id);
    } catch (error: unknown) {
      logger.error(`Failed to add operation to dead letter queue: ${error}`);
      return err("QUEUE_ERROR");
    }
  }

  private calculateInitialDelay(priority: "critical" | "high" | "normal" | "low"): number {
    // Critical operations retry immediately, others have initial delays
    const delays = {
      critical: 0,
      high: 30000, // 30 seconds
      normal: 300000, // 5 minutes
      low: 900000, // 15 minutes
    };
    return delays[priority];
  }

  /**
   * @method getQueueStats
   * @description Reads the dead letter queue's statistics.
   * @returns The statistics.
   */
  async getQueueStats(): Promise<{
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed: number;
  }> {
    const waiting = await this.queue.getWaiting();
    const active = await this.queue.getActive();
    const completed = await this.queue.getCompleted();
    const failed = await this.queue.getFailed();
    const delayed = await this.queue.getDelayed();

    return {
      waiting: waiting.length,
      active: active.length,
      completed: completed.length,
      failed: failed.length,
      delayed: delayed.length,
    };
  }
}

// Global instance
let globalDeadLetterQueue: DeadLetterQueueManager | null = null;

/**
 * @description Returns the process's dead letter queue manager, building it on the first call.
 * @param config - Configuration used when the manager is built; ignored afterwards.
 * @returns The manager.
 */
export function createDeadLetterQueue(config: DeadLetterQueueConfig): DeadLetterQueueManager {
  if (!globalDeadLetterQueue) {
    globalDeadLetterQueue = new DeadLetterQueueManager(config);
  }
  return globalDeadLetterQueue;
}

/**
 * @description Returns the process's dead letter queue manager.
 * @returns The manager, or null before `createDeadLetterQueue` ran.
 */
export function getDeadLetterQueue(): DeadLetterQueueManager | null {
  return globalDeadLetterQueue;
}

/**
 * @description Forgets the process's dead letter queue manager, so the next
 *   `createDeadLetterQueue` builds a new one. It does not close the old one.
 */
export function resetDeadLetterQueue(): void {
  globalDeadLetterQueue = null;
}
