/**
 * @file queueRoutes.ts
 * @description Admin endpoints for monitoring and managing the BullMQ publishing queue
 *              including job listing, stats and retry. The composition root builds that
 *              queue and passes it in the plugin's options.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import type { Job, Queue } from "bullmq";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { requireAdminAuth } from "./auth/adminAuthMiddleware.js";
import { requirePermission } from "../auth/rbacMiddleware.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { createLogger } from "../lib/logger.js";

const log = createLogger("admin-queue-routes");

/** The publish queue, narrowed to the operations these routes call on it. */
type PublishQueue = Pick<Queue, "name" | "getJobCounts" | "getJobs" | "getJob">;

/** What the composition root hands the queue routes. */
interface QueueRoutesOptions {
  /** The publish queue; the root owns its connection and closes it with the app. */
  queue: PublishQueue;
}

// ---------------------------------------------------------------------------
// Validation schemas
// ---------------------------------------------------------------------------

/** The job states these routes count and list. A job of a queue paused under bullmq 6 waits. */
const JOB_STATES = ["waiting", "active", "completed", "failed", "delayed"] as const;

function isJobState(state: string): state is (typeof JOB_STATES)[number] {
  return JOB_STATES.some((known) => known === state);
}

const JobIdSchema = z.object({ id: z.string().min(1) });

const ListJobsQuerySchema = z.object({
  // Comma-separated. A list with no state of ours is refused: the queue reads an empty one as all.
  types: z
    .string()
    .transform((list) => list.split(",").filter(isJobState))
    .refine((states) => states.length > 0)
    .optional(),
  start: z.coerce.number().int().min(0).optional(),
  end: z.coerce.number().int().min(0).optional(),
});

// ---------------------------------------------------------------------------
// Route handler
// ---------------------------------------------------------------------------

class QueueRouteHandler extends BaseRouteHandler {
  protected routeName = "admin-queue";

  constructor(private readonly queue: PublishQueue) {
    super();
  }

  /**
   * @method getStats
   * @description GET /admin/queue/stats. Answers the publish queue's job counts per state and the
   *   success rate over finished jobs, 100 when none has finished.
   * @param request - The authenticated request; it carries no parameters
   * @param reply - The reply the counts are sent on
   */
  async getStats(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Getting queue stats");

    try {
      const counts = await this.queue.getJobCounts(...JOB_STATES);

      const completedCount = counts.completed ?? 0;
      const failedCount = counts.failed ?? 0;
      const total = Object.values(counts).reduce((sum, c) => sum + c, 0);
      const successRate =
        completedCount + failedCount > 0
          ? (completedCount / (completedCount + failedCount)) * 100
          : 100;

      this.sendSuccess(ctx, {
        total,
        queued: (counts.waiting ?? 0) + (counts.delayed ?? 0),
        processing: counts.active ?? 0,
        published: completedCount,
        failed: failedCount,
        successRate: Math.round(successRate * 100) / 100,
      });
    } catch (error) {
      this.logError(ctx, "Failed to get queue stats", {
        error: error instanceof Error ? error.message : String(error),
      });
      this.sendError(ctx, 500, "Failed to get queue stats");
    }
  }

  /**
   * @method listJobs
   * @description GET /admin/queue/jobs. Answers the jobs in the requested states, the valid ones
   *   among them, within the requested range, 0 to 49 by default; with no state requested, the
   *   jobs that wait, run, failed, are delayed or completed. A list of states with no valid one
   *   answers 400.
   * @param request - The request, whose query carries the comma-separated states and the range
   * @param reply - The reply the jobs are sent on
   */
  async listJobs(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Listing queue jobs");

    const queryResult = await this.validateQuery(ctx, ListJobsQuerySchema);
    if (!queryResult.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const { types, start, end } = queryResult.value;
    const states = types ?? ["waiting", "active", "failed", "delayed", "completed"];
    const rangeStart = start ?? 0;
    const rangeEnd = end ?? 49;

    try {
      const jobs = await this.queue.getJobs(states, rangeStart, rangeEnd);
      const items = jobs.map((job) => this.formatJob(job));

      this.sendSuccess(ctx, {
        items,
        total: items.length,
      });
    } catch (error) {
      this.logError(ctx, "Failed to list queue jobs", {
        error: error instanceof Error ? error.message : String(error),
      });
      this.sendError(ctx, 500, "Failed to list queue jobs");
    }
  }

  /**
   * @method retryJob
   * @description POST /admin/queue/jobs/:id/retry. Retries the job the queue holds under that
   *   id; 404 when it holds none.
   * @param request - The request, whose params carry the job id
   * @param reply - The reply the outcome is sent on
   */
  async retryJob(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsResult = await this.validateParams(ctx, JobIdSchema);
    if (!paramsResult.ok) {
      return this.sendError(ctx, 400, "Invalid job ID");
    }

    const { id } = paramsResult.value;

    try {
      const job = await this.queue.getJob(id);
      if (!job) {
        return this.sendError(ctx, 404, "Job not found");
      }

      await job.retry();
      this.logInfo(ctx, "Job retried", { jobId: id });
      this.sendSuccess(ctx, { retried: true, jobId: id });
    } catch (error) {
      this.logError(ctx, "Failed to retry job", {
        jobId: id,
        error: error instanceof Error ? error.message : String(error),
      });
      this.sendError(ctx, 500, "Failed to retry job");
    }
  }

  private formatJob(job: Job): Record<string, unknown> {
    return {
      id: job.id,
      name: job.name,
      data: job.data,
      progress: job.progress,
      attemptsMade: job.attemptsMade,
      ...(job.opts?.attempts !== undefined && { maxAttempts: job.opts.attempts }),
      timestamp: job.timestamp,
      processedOn: job.processedOn,
      finishedOn: job.finishedOn,
      ...(job.failedReason && { failedReason: job.failedReason }),
      ...(job.stacktrace?.length && { stacktrace: job.stacktrace }),
      delay: job.delay,
    };
  }
}

// ---------------------------------------------------------------------------
// Plugin registration
// ---------------------------------------------------------------------------

/**
 * @description Registers the queue stats, job list and job retry routes, each behind
 *   administrator authentication and the `SYSTEM_MONITOR` permission.
 * @param fastify - The instance the routes are registered on
 * @param options - The publish queue the composition root built
 */
export const queueRoutes: FastifyPluginAsync<QueueRoutesOptions> = async (fastify, { queue }) => {
  log.info(`Queue management routes registered — queue: ${queue.name}`);

  const handler = new QueueRouteHandler(queue);

  // Stats overview
  fastify.get(
    "/admin/queue/stats",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.SYSTEM_MONITOR)],
      schema: { tags: ["Admin Queues"], summary: "Get queue statistics" },
    },
    (req, rep) => handler.getStats(req, rep)
  );

  // List jobs (with optional type filter + pagination)
  fastify.get(
    "/admin/queue/jobs",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.SYSTEM_MONITOR)],
      schema: { tags: ["Admin Queues"], summary: "List queue jobs" },
    },
    (req, rep) => handler.listJobs(req, rep)
  );

  // Retry a failed job
  fastify.post(
    "/admin/queue/jobs/:id/retry",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.SYSTEM_MONITOR)],
      schema: { tags: ["Admin Queues"], summary: "Retry failed job" },
    },
    (req, rep) => handler.retryJob(req, rep)
  );
};
