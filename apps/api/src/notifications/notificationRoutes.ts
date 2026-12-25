/**
 * @file notificationRoutes.ts
 * @description Fastify plugin registering notification management endpoints.
 *   Resolves use cases from DI and delegates to handler methods.
 *   Includes SSE streaming for real-time notification delivery.
 * @layer infrastructure
 */

import { randomUUID } from "crypto";
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import { TOKENS } from "../infrastructure/container/types.js";
import type { GetNotificationsQuery } from "@core/notifications/GetNotificationsQuery.js";
import type {
  MarkNotificationReadUseCase,
  MarkAllNotificationsReadUseCase,
} from "@core/notifications/MarkNotificationReadUseCase.js";
import type { GetUnreadCountQuery } from "@core/notifications/GetUnreadCountQuery.js";
import type { NotificationBroadcaster } from "../services/NotificationBroadcaster.js";
import type { StreamConnectionTracker } from "../services/StreamConnectionTracker.js";
import type { NotificationPreferenceRepository } from "@core/domain/repositories/NotificationRepository.js";
import { NOTIFICATION_TYPES } from "@core/domain/value-objects/NotificationType.js";
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";

// --- Zod Schemas ---

const ListQuerySchema = z.object({
  cursor: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  unreadOnly: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
});

const NotificationIdParamsSchema = z.object({
  id: z.string().uuid(),
});

const notificationTypeValues = Object.values(NOTIFICATION_TYPES) as [string, ...string[]];

const UpdatePreferenceBodySchema = z.object({
  preferences: z.array(
    z.object({
      type: z.enum(notificationTypeValues),
      enabled: z.boolean(),
    })
  ),
});

/**
 * @class NotificationRouteHandler
 * @description Route handler for notification management endpoints.
 *   All operations delegate to application-layer use cases.
 */
class NotificationRouteHandler extends BaseRouteHandler {
  protected routeName = "notifications";

  constructor(
    private readonly getQuery: GetNotificationsQuery,
    private readonly markReadUseCase: MarkNotificationReadUseCase,
    private readonly markAllReadUseCase: MarkAllNotificationsReadUseCase,
    private readonly unreadCountQuery: GetUnreadCountQuery,
    private readonly preferenceRepo: NotificationPreferenceRepository,
    private readonly broadcaster: NotificationBroadcaster,
    private readonly scheduler: BackgroundTaskScheduler,
    private readonly streamTracker: StreamConnectionTracker
  ) {
    super();
  }

  /**
   * @method listNotifications
   * @description GET /notifications -- Lists notifications with cursor pagination
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async listNotifications(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validation = await this.validateRequest<{
      query: z.infer<typeof ListQuerySchema>;
    }>(ctx, { query: ListQuerySchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const user = request.customerUser;
    if (!user) {
      return this.sendError(ctx, 401, "Authentication required");
    }

    const result = await this.getQuery.execute({
      recipientId: user.id,
      ...(validation.value.query.cursor !== undefined && {
        cursor: validation.value.query.cursor,
      }),
      ...(validation.value.query.limit !== undefined && {
        limit: validation.value.query.limit,
      }),
      ...(validation.value.query.unreadOnly !== undefined && {
        unreadOnly: validation.value.query.unreadOnly,
      }),
    });

    if (!result.ok) {
      return this.sendError(ctx, 500, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method getUnreadCount
   * @description GET /notifications/unread-count -- Returns unread notification count
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async getUnreadCount(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const user = request.customerUser;
    if (!user) {
      return this.sendError(ctx, 401, "Authentication required");
    }

    const result = await this.unreadCountQuery.execute({
      recipientId: user.id,
    });

    if (!result.ok) {
      return this.sendError(ctx, 500, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method markAsRead
   * @description PATCH /notifications/:id/read -- Marks a single notification as read; 404 when it
   *   is another Member's
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async markAsRead(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validation = await this.validateRequest<{
      params: z.infer<typeof NotificationIdParamsSchema>;
    }>(ctx, { params: NotificationIdParamsSchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid notification ID");
    }

    const user = request.customerUser;
    if (!user) {
      sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
      return;
    }

    const result = await this.markReadUseCase.execute({
      notificationId: validation.value.params.id,
      recipientId: user.id,
    });

    if (!result.ok) {
      const statusCode = result.error.code === "NOT_FOUND" ? 404 : 500;
      return this.sendError(ctx, statusCode, result.error.message);
    }

    this.sendSuccess(ctx, { read: true });
  }

  /**
   * @method markAllAsRead
   * @description POST /notifications/mark-all-read -- Marks all notifications as read
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async markAllAsRead(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const user = request.customerUser;
    if (!user) {
      return this.sendError(ctx, 401, "Authentication required");
    }

    const result = await this.markAllReadUseCase.execute({
      recipientId: user.id,
    });

    if (!result.ok) {
      return this.sendError(ctx, 500, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method getPreferences
   * @description GET /notifications/preferences -- Returns notification preferences
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async getPreferences(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const user = request.customerUser;
    if (!user) {
      return this.sendError(ctx, 401, "Authentication required");
    }

    const preferences = await this.preferenceRepo.findByMember(user.id);
    this.sendSuccess(ctx, { preferences });
  }

  /**
   * @method updatePreferences
   * @description PUT /notifications/preferences -- Updates notification preferences
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async updatePreferences(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validation = await this.validateRequest<{
      body: z.infer<typeof UpdatePreferenceBodySchema>;
    }>(ctx, { body: UpdatePreferenceBodySchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const user = request.customerUser;
    if (!user) {
      return this.sendError(ctx, 401, "Authentication required");
    }

    const { preferences } = validation.value.body;

    for (const pref of preferences) {
      await this.preferenceRepo.upsert(user.id, pref.type, pref.enabled);
    }

    // Return updated preferences
    const updated = await this.preferenceRepo.findByMember(user.id);
    this.sendSuccess(ctx, { preferences: updated });
  }

  /**
   * @method streamNotifications
   * @description GET /notifications/stream -- SSE endpoint for real-time notifications
   * @param request - Authenticated client request; its customer user is the notification recipient
   * @param reply - Fastify reply the response is written to
   */
  async streamNotifications(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const user = request.customerUser;
    if (!user) {
      return reply.code(401).send({ ok: false, error: "Authentication required" });
    }

    // Reserve a per-account stream slot before allocating any per-connection state
    // (subscription, heartbeat). Rejects when the cap is reached — DoS protection.
    const subId = randomUUID();
    if (!this.streamTracker.tryReserve(user.accountId, subId)) {
      return reply.code(429).send({
        ok: false,
        error: "Too many concurrent streams for account",
        maxConcurrent: this.streamTracker.getMaxPerAccount(),
      });
    }

    // Set SSE headers
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });

    // Send initial connection event
    reply.raw.write(`data: ${JSON.stringify({ type: "connected" })}\n\n`);

    // Subscribe to broadcaster
    this.broadcaster.subscribe(subId, user.id, (event) => {
      try {
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      } catch {
        // Connection closed
        this.broadcaster.unsubscribe(subId);
      }
    });

    // Send heartbeat every 30 seconds. Task ID is unique per SSE connection via subId.
    const heartbeatTaskId = `notification-stream-heartbeat-${subId}`;
    this.scheduler.register(
      heartbeatTaskId,
      () => {
        try {
          reply.raw.write(": heartbeat\n\n");
        } catch {
          this.scheduler.unregister(heartbeatTaskId);
          this.broadcaster.unsubscribe(subId);
          this.streamTracker.release(user.accountId, subId);
        }
      },
      30_000
    );

    // Cleanup on client disconnect
    request.raw.on("close", () => {
      this.scheduler.unregister(heartbeatTaskId);
      this.broadcaster.unsubscribe(subId);
      this.streamTracker.release(user.accountId, subId);
    });
  }
}

/**
 * @description Fastify plugin that registers notification management routes under /notifications.
 *   Every route requires client authentication.
 * @param app - Fastify instance whose container supplies the use cases, the broadcaster, the scheduler and the stream tracker
 */
export const notificationRoutes: FastifyPluginAsync = async (app) => {
  const getQuery = app.container.resolve<GetNotificationsQuery>(TOKENS.GetNotificationsQuery);
  const markReadUseCase = app.container.resolve<MarkNotificationReadUseCase>(
    TOKENS.MarkNotificationReadUseCase
  );
  const markAllReadUseCase = app.container.resolve<MarkAllNotificationsReadUseCase>(
    TOKENS.MarkAllNotificationsReadUseCase
  );
  const unreadCountQuery = app.container.resolve<GetUnreadCountQuery>(TOKENS.GetUnreadCountQuery);
  const preferenceRepo = app.container.resolve<NotificationPreferenceRepository>(
    TOKENS.NotificationPreferenceRepository
  );
  const broadcaster = app.container.resolve<NotificationBroadcaster>(
    TOKENS.NotificationBroadcaster
  );
  const scheduler = app.container.resolve<BackgroundTaskScheduler>(TOKENS.BackgroundTaskScheduler);
  const streamTracker = app.container.resolve<StreamConnectionTracker>(
    TOKENS.StreamConnectionTracker
  );

  const handler = new NotificationRouteHandler(
    getQuery,
    markReadUseCase,
    markAllReadUseCase,
    unreadCountQuery,
    preferenceRepo,
    broadcaster,
    scheduler,
    streamTracker
  );

  // List notifications with cursor pagination
  app.get(
    "/notifications",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "List notifications with cursor pagination" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.listNotifications(request, reply)
  );

  // Get unread count
  app.get(
    "/notifications/unread-count",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "Get unread notification count" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.getUnreadCount(request, reply)
  );

  // Mark single notification as read
  app.patch(
    "/notifications/:id/read",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "Mark a single notification as read" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.markAsRead(request, reply)
  );

  // Mark all notifications as read
  app.post(
    "/notifications/mark-all-read",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "Mark all notifications as read" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.markAllAsRead(request, reply)
  );

  // Get preferences
  app.get(
    "/notifications/preferences",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "Get notification preferences" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.getPreferences(request, reply)
  );

  // Update preferences
  app.put(
    "/notifications/preferences",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "Update notification preferences" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.updatePreferences(request, reply)
  );

  // SSE stream for real-time notifications
  app.get(
    "/notifications/stream",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Notifications"], summary: "Stream real-time notifications via SSE" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.streamNotifications(request, reply)
  );
};
