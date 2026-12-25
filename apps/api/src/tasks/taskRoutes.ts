/**
 * @file taskRoutes.ts
 * @description REST API routes for Task management.
 *
 *   GET    /api/tasks          -> ListTasksQuery
 *   POST   /api/tasks          -> CreateTaskUseCase
 *   GET    /api/tasks/:id      -> GetTaskQuery
 *   PATCH  /api/tasks/:id      -> UpdateTaskUseCase
 *   POST   /api/tasks/:id/complete -> CompleteTaskUseCase
 *   POST   /api/tasks/:id/cancel   -> CancelTaskUseCase
 *   DELETE /api/tasks/:id      -> soft delete
 *
 * @layer infrastructure
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { TOKENS } from "../infrastructure/container/types.js";
import { requireClientAuth, type CustomerRequestUser } from "../auth/customerAuthMiddleware.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import type { CreateTaskUseCase } from "@core/tasks/CreateTaskUseCase.js";
import type { UpdateTaskUseCase } from "@core/tasks/UpdateTaskUseCase.js";
import type { CompleteTaskUseCase } from "@core/tasks/CompleteTaskUseCase.js";
import type { CancelTaskUseCase } from "@core/tasks/CancelTaskUseCase.js";
import type { ListTasksQuery } from "@core/tasks/ListTasksQuery.js";
import type { GetTaskQuery } from "@core/tasks/GetTaskQuery.js";
import type { TaskRepository } from "@core/domain/repositories/TaskRepository.js";

// ============================================================================
// Schemas
// ============================================================================

const TaskIdParamSchema = z.object({
  id: z.string().min(1),
});

const ListQuerySchema = z.object({
  projectId: z.string().optional(),
  assigneeId: z.string().optional(),
  status: z.enum(["OPEN", "IN_PROGRESS", "COMPLETED", "CANCELLED"]).optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const CreateBodySchema = z.object({
  projectId: z.string().optional(),
  title: z.string().min(1).max(200),
  description: z.string().optional(),
  assigneeId: z.string().optional(),
  dueDate: z.coerce.date().optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
  postId: z.string().optional(),
});

const UpdateBodySchema = z.object({
  title: z.string().min(1).max(200).optional(),
  description: z.string().optional(),
  assigneeId: z.string().optional(),
  dueDate: z.coerce.date().optional(),
  priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).optional(),
});

// ============================================================================
// Handler
// ============================================================================

/**
 * @class TaskRouteHandler
 * @description Route handler for the task endpoints. The Member who creates, completes or cancels
 *   a task, and the Organization whose tasks a request reads or changes, are the principal of the
 *   access token, never a value of the request. An assignee is a target, and the request names it.
 */
class TaskRouteHandler extends BaseRouteHandler {
  protected routeName = "tasks";

  constructor(
    private readonly createUseCase: CreateTaskUseCase,
    private readonly updateUseCase: UpdateTaskUseCase,
    private readonly completeUseCase: CompleteTaskUseCase,
    private readonly cancelUseCase: CancelTaskUseCase,
    private readonly listQuery: ListTasksQuery,
    private readonly getQuery: GetTaskQuery,
    private readonly taskRepository: TaskRepository
  ) {
    super();
  }

  /**
   * @method list
   * @description GET /tasks -- Lists the tasks of the signed-in Member's Organization
   * @param request - The request, whose query carries the optional filters and the page
   * @param reply - The reply the tasks are sent on
   */
  async list(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const queryValidation = await this.validateQuery(ctx, ListQuerySchema);
    if (!queryValidation.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const principal = this.principal(ctx);
    if (principal === null) return;

    const q = queryValidation.value;
    const result = await this.listQuery.execute({
      accountId: principal.accountId,
      ...(q.projectId !== undefined && { projectId: q.projectId }),
      ...(q.assigneeId !== undefined && { assigneeId: q.assigneeId }),
      ...(q.status !== undefined && { status: q.status }),
      ...(q.priority !== undefined && { priority: q.priority }),
      ...(q.limit !== undefined && { limit: q.limit }),
      ...(q.offset !== undefined && { offset: q.offset }),
    });

    if (!result.ok) {
      return this.sendError(ctx, 400, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method create
   * @description POST /tasks -- Creates a task in the name of the signed-in Member
   * @param request - The request, whose body carries the task's fields
   * @param reply - The reply the new task's id is sent on
   */
  async create(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const bodyValidation = await this.validateBody(ctx, CreateBodySchema);
    if (!bodyValidation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const principal = this.principal(ctx);
    if (principal === null) return;

    const body = bodyValidation.value;
    const result = await this.createUseCase.execute({
      accountId: principal.accountId,
      title: body.title,
      createdById: principal.id,
      ...(body.projectId !== undefined && { projectId: body.projectId }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.assigneeId !== undefined && { assigneeId: body.assigneeId }),
      ...(body.dueDate !== undefined && { dueDate: body.dueDate }),
      ...(body.priority !== undefined && { priority: body.priority }),
      ...(body.postId !== undefined && { postId: body.postId }),
    });

    if (!result.ok) {
      return this.sendError(ctx, 400, result.error.message);
    }

    reply.status(201);
    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method get
   * @description GET /tasks/:id -- Returns one task of the signed-in Member's Organization
   * @param request - The request, whose params name the task
   * @param reply - The reply the task is sent on
   */
  async get(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const target = await this.taskTarget(ctx);
    if (target === null) return;

    const result = await this.getQuery.execute({
      taskId: target.taskId,
      accountId: target.principal.accountId,
    });

    if (!result.ok) {
      const status = result.error.code === "NOT_FOUND" ? 404 : 400;
      return this.sendError(ctx, status, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method update
   * @description PATCH /tasks/:id -- Updates a task of the signed-in Member's Organization
   * @param request - The request, whose params name the task and whose body carries the fields to
   *   change
   * @param reply - The reply the outcome is sent on
   */
  async update(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const target = await this.taskTarget(ctx);
    if (target === null) return;

    const bodyValidation = await this.validateBody(ctx, UpdateBodySchema);
    if (!bodyValidation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const body = bodyValidation.value;
    const result = await this.updateUseCase.execute({
      taskId: target.taskId,
      accountId: target.principal.accountId,
      ...(body.title !== undefined && { title: body.title }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.assigneeId !== undefined && { assigneeId: body.assigneeId }),
      ...(body.dueDate !== undefined && { dueDate: body.dueDate }),
      ...(body.priority !== undefined && { priority: body.priority }),
    });

    if (!result.ok) {
      const status = result.error.code === "NOT_FOUND" ? 404 : 400;
      return this.sendError(ctx, status, result.error.message);
    }

    this.sendSuccess(ctx, { updated: true });
  }

  /**
   * @method complete
   * @description POST /tasks/:id/complete -- Completes a task in the name of the signed-in Member;
   *   403 when it is neither its creator nor its assignee. The request needs no body, and one it
   *   carries is not read
   * @param request - The request, whose params name the task
   * @param reply - The reply the outcome is sent on
   */
  async complete(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const target = await this.taskTarget(ctx);
    if (target === null) return;

    const result = await this.completeUseCase.execute({
      taskId: target.taskId,
      accountId: target.principal.accountId,
      completedById: target.principal.id,
    });

    if (!result.ok) {
      const status =
        result.error.code === "NOT_FOUND" ? 404 : result.error.code === "FORBIDDEN" ? 403 : 400;
      return this.sendError(ctx, status, result.error.message);
    }

    this.sendSuccess(ctx, { completed: true });
  }

  /**
   * @method cancelTask
   * @description POST /tasks/:id/cancel -- Cancels a task in the name of the signed-in Member; 403
   *   when it is not its creator. The request needs no body, and one it carries is not read
   * @param request - The request, whose params name the task
   * @param reply - The reply the outcome is sent on
   */
  async cancelTask(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const target = await this.taskTarget(ctx);
    if (target === null) return;

    const result = await this.cancelUseCase.execute({
      taskId: target.taskId,
      accountId: target.principal.accountId,
      cancelledById: target.principal.id,
    });

    if (!result.ok) {
      const status =
        result.error.code === "NOT_FOUND" ? 404 : result.error.code === "FORBIDDEN" ? 403 : 400;
      return this.sendError(ctx, status, result.error.message);
    }

    this.sendSuccess(ctx, { cancelled: true });
  }

  /**
   * @method deleteTask
   * @description DELETE /tasks/:id -- Soft-deletes a task of the signed-in Member's Organization.
   *   The request needs no body, and one it carries is not read
   * @param request - The request, whose params name the task
   * @param reply - The reply the outcome is sent on
   */
  async deleteTask(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const target = await this.taskTarget(ctx);
    if (target === null) return;

    // Verify ownership before soft-deleting
    const findResult = await this.taskRepository.findById(target.taskId);
    if (!findResult.ok) {
      return this.sendError(ctx, 404, "Task not found");
    }
    if (findResult.value.accountId !== target.principal.accountId) {
      return this.sendError(ctx, 404, "Task not found");
    }

    const result = await this.taskRepository.softDelete(target.taskId);
    if (!result.ok) {
      return this.sendError(ctx, 400, result.error.message);
    }

    this.sendSuccess(ctx, { deleted: true });
  }

  /** The task the request names and the signed-in Member, or null once the failure is sent. */
  private async taskTarget(
    ctx: RouteContext
  ): Promise<{ taskId: string; principal: CustomerRequestUser } | null> {
    const params = await this.validateParams(ctx, TaskIdParamSchema);
    if (!params.ok) {
      this.sendError(ctx, 400, "Invalid task ID");
      return null;
    }

    const principal = this.principal(ctx);
    return principal === null ? null : { taskId: params.value.id, principal };
  }

  /** The signed-in Member, or null once the 401 of a request with no principal is sent. */
  private principal({ request, reply }: RouteContext): CustomerRequestUser | null {
    if (request.customerUser === undefined) {
      sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
      return null;
    }
    return request.customerUser;
  }
}

// ============================================================================
// Plugin
// ============================================================================

/**
 * @description Registers the task routes, each behind customer authentication, with the use cases
 *   and the repository resolved from the container.
 * @param app - The instance the routes are registered on
 */
export const taskRoutes: FastifyPluginAsync = async (app) => {
  const handler = new TaskRouteHandler(
    app.container.resolve<CreateTaskUseCase>(TOKENS.CreateTaskUseCase),
    app.container.resolve<UpdateTaskUseCase>(TOKENS.UpdateTaskUseCase),
    app.container.resolve<CompleteTaskUseCase>(TOKENS.CompleteTaskUseCase),
    app.container.resolve<CancelTaskUseCase>(TOKENS.CancelTaskUseCase),
    app.container.resolve<ListTasksQuery>(TOKENS.ListTasksQuery),
    app.container.resolve<GetTaskQuery>(TOKENS.GetTaskQuery),
    app.container.resolve<TaskRepository>(TOKENS.TaskRepository)
  );

  app.get(
    "/tasks",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "List tasks with filters" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.list(request, reply)
  );

  app.post(
    "/tasks",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "Create a new task" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.create(request, reply)
  );

  app.get(
    "/tasks/:id",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "Get a single task" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.get(request, reply)
  );

  app.patch(
    "/tasks/:id",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "Update a task" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.update(request, reply)
  );

  app.post(
    "/tasks/:id/complete",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "Complete a task" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.complete(request, reply)
  );

  app.post(
    "/tasks/:id/cancel",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "Cancel a task" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.cancelTask(request, reply)
  );

  app.delete(
    "/tasks/:id",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Tasks"], summary: "Soft-delete a task" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.deleteTask(request, reply)
  );
};
