/**
 * @file approvalRoutes.ts
 * @description Fastify plugin registering content approval workflow endpoints.
 *   Resolves use cases from DI and delegates to handler methods.
 * @layer infrastructure
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { requireClientAuth, type CustomerRequestUser } from "../auth/customerAuthMiddleware.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { SubmitForReviewUseCase } from "@core/approvals/SubmitForReviewUseCase.js";
import type { ApprovePostUseCase } from "@core/approvals/ApprovePostUseCase.js";
import type { RejectPostUseCase } from "@core/approvals/RejectPostUseCase.js";
import type { GetApprovalHistoryQuery } from "@core/approvals/GetApprovalHistoryQuery.js";
import type { GetPendingApprovalsQuery } from "@core/approvals/GetPendingApprovalsQuery.js";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";

// --- Zod Schemas ---

const PostIdParamsSchema = z.object({
  postId: z.string().uuid(),
});

const ApprovalIdParamsSchema = z.object({
  id: z.string().uuid(),
});

const SubmitForReviewBodySchema = z.object({
  comment: z.string().max(2000).optional(),
  workflowId: z.string().min(1).optional(),
});

const ReviewBodySchema = z.object({
  comment: z.string().max(2000).optional(),
});

/**
 * @class ApprovalRouteHandler
 * @description Route handler for content approval workflow endpoints.
 *   All operations delegate to application-layer use cases. The Member who submits or reviews,
 *   and the Organization it acts for, are the principal of the access token, never a value of
 *   the request.
 */
class ApprovalRouteHandler extends BaseRouteHandler {
  protected routeName = "approvals";

  constructor(
    private readonly submitUseCase: SubmitForReviewUseCase,
    private readonly approveUseCase: ApprovePostUseCase,
    private readonly rejectUseCase: RejectPostUseCase,
    private readonly historyQuery: GetApprovalHistoryQuery,
    private readonly pendingQuery: GetPendingApprovalsQuery
  ) {
    super();
  }

  /**
   * @method submitForReview
   * @description POST /posts/:postId/submit-for-review -- Submits a post for content review in the
   *   name of the signed-in Member. With no workflow named, the default one of the Member's
   *   Organization applies
   * @param request - The request, whose params name the post and whose body carries the optional
   *   comment and workflow
   * @param reply - The reply the new request's id is sent on, with 201
   */
  async submitForReview(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsValidation = await this.validateRequest<{
      params: z.infer<typeof PostIdParamsSchema>;
    }>(ctx, { params: PostIdParamsSchema });

    if (!paramsValidation.ok) {
      return this.sendError(ctx, 400, "Invalid post ID");
    }

    const bodyValidation = await this.validateRequest<{
      body: z.infer<typeof SubmitForReviewBodySchema>;
    }>(ctx, { body: SubmitForReviewBodySchema });

    if (!bodyValidation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const principal = this.principal(ctx);
    if (principal === null) return;

    const { postId } = paramsValidation.value.params;
    const body = bodyValidation.value.body;

    const result = await this.submitUseCase.execute({
      postId,
      submitterId: principal.id,
      accountId: principal.accountId,
      ...(body.comment !== undefined && { comment: body.comment }),
      ...(body.workflowId !== undefined && { workflowId: body.workflowId }),
    });

    if (!result.ok) {
      const statusMap: Record<string, number> = {
        NOT_FOUND: 404,
        VALIDATION_FAILED: 400,
        CONFLICT: 409,
      };
      const statusCode = statusMap[result.error.code] ?? 500;
      return this.sendError(ctx, statusCode, result.error.message);
    }

    this.sendSuccess(ctx, result.value, 201);
  }

  /**
   * @method approve
   * @description POST /approvals/:id/approve -- Approves an approval request in the name of the
   *   signed-in Member
   * @param request - The request, whose params name the approval request and whose body carries
   *   the optional comment
   * @param reply - The reply the outcome is sent on
   */
  async approve(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsValidation = await this.validateRequest<{
      params: z.infer<typeof ApprovalIdParamsSchema>;
    }>(ctx, { params: ApprovalIdParamsSchema });

    if (!paramsValidation.ok) {
      return this.sendError(ctx, 400, "Invalid approval request ID");
    }

    const bodyValidation = await this.validateRequest<{
      body: z.infer<typeof ReviewBodySchema>;
    }>(ctx, { body: ReviewBodySchema });

    if (!bodyValidation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const principal = this.principal(ctx);
    if (principal === null) return;

    const { id } = paramsValidation.value.params;
    const body = bodyValidation.value.body;

    const result = await this.approveUseCase.execute({
      requestId: id,
      accountId: principal.accountId,
      reviewerId: principal.id,
      ...(body.comment !== undefined && { comment: body.comment }),
    });

    if (!result.ok) {
      const statusMap: Record<string, number> = {
        NOT_FOUND: 404,
        VALIDATION_FAILED: 400,
      };
      const statusCode = statusMap[result.error.code] ?? 500;
      return this.sendError(ctx, statusCode, result.error.message);
    }

    this.sendSuccess(ctx, { approved: true });
  }

  /**
   * @method reject
   * @description POST /approvals/:id/reject -- Rejects an approval request in the name of the
   *   signed-in Member
   * @param request - The request, whose params name the approval request and whose body carries
   *   the optional comment
   * @param reply - The reply the outcome is sent on
   */
  async reject(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsValidation = await this.validateRequest<{
      params: z.infer<typeof ApprovalIdParamsSchema>;
    }>(ctx, { params: ApprovalIdParamsSchema });

    if (!paramsValidation.ok) {
      return this.sendError(ctx, 400, "Invalid approval request ID");
    }

    const bodyValidation = await this.validateRequest<{
      body: z.infer<typeof ReviewBodySchema>;
    }>(ctx, { body: ReviewBodySchema });

    if (!bodyValidation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const principal = this.principal(ctx);
    if (principal === null) return;

    const { id } = paramsValidation.value.params;
    const body = bodyValidation.value.body;

    const result = await this.rejectUseCase.execute({
      requestId: id,
      accountId: principal.accountId,
      reviewerId: principal.id,
      ...(body.comment !== undefined && { comment: body.comment }),
    });

    if (!result.ok) {
      const statusMap: Record<string, number> = {
        NOT_FOUND: 404,
        VALIDATION_FAILED: 400,
      };
      const statusCode = statusMap[result.error.code] ?? 500;
      return this.sendError(ctx, statusCode, result.error.message);
    }

    this.sendSuccess(ctx, { rejected: true });
  }

  /**
   * @method getHistory
   * @description GET /posts/:postId/approvals -- Returns approval history for a post of the
   *   signed-in Member's Organization; any other post has an empty one
   * @param request - The request, whose params name the post
   * @param reply - The reply the approval requests are sent on
   */
  async getHistory(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validation = await this.validateRequest<{
      params: z.infer<typeof PostIdParamsSchema>;
    }>(ctx, { params: PostIdParamsSchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid post ID");
    }

    const principal = this.principal(ctx);
    if (principal === null) return;

    const result = await this.historyQuery.execute({
      postId: validation.value.params.postId,
      accountId: principal.accountId,
    });

    if (!result.ok) {
      return this.sendError(ctx, 500, result.error.message);
    }

    this.sendSuccess(ctx, { approvals: result.value });
  }

  /**
   * @method getPending
   * @description GET /approvals/pending -- Returns the requests of the signed-in Member's
   *   Organization that wait for its review
   * @param request - The request; its principal is the reviewer
   * @param reply - The reply the approval requests are sent on
   */
  async getPending(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const principal = this.principal(ctx);
    if (principal === null) return;

    const result = await this.pendingQuery.execute({
      reviewerId: principal.id,
      accountId: principal.accountId,
    });

    if (!result.ok) {
      return this.sendError(ctx, 500, result.error.message);
    }

    this.sendSuccess(ctx, { approvals: result.value });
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

/**
 * @description Registers the content approval routes, each behind customer authentication, with
 *   the use cases resolved from the container.
 * @param app - The instance the routes are registered on
 */
export const approvalRoutes: FastifyPluginAsync = async (app) => {
  const submitUseCase = app.container.resolve<SubmitForReviewUseCase>(
    TOKENS.SubmitForReviewUseCase
  );
  const approveUseCase = app.container.resolve<ApprovePostUseCase>(TOKENS.ApprovePostUseCase);
  const rejectUseCase = app.container.resolve<RejectPostUseCase>(TOKENS.RejectPostUseCase);
  const historyQuery = app.container.resolve<GetApprovalHistoryQuery>(
    TOKENS.GetApprovalHistoryQuery
  );
  const pendingQuery = app.container.resolve<GetPendingApprovalsQuery>(
    TOKENS.GetPendingApprovalsQuery
  );

  const handler = new ApprovalRouteHandler(
    submitUseCase,
    approveUseCase,
    rejectUseCase,
    historyQuery,
    pendingQuery
  );

  // Submit a post for content review
  app.post(
    "/posts/:postId/submit-for-review",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Approvals"], summary: "Submit post for review" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.submitForReview(request, reply)
  );

  // Approve an approval request
  app.post(
    "/approvals/:id/approve",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Approvals"], summary: "Approve an approval request" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.approve(request, reply)
  );

  // Reject an approval request
  app.post(
    "/approvals/:id/reject",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Approvals"], summary: "Reject an approval request" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.reject(request, reply)
  );

  // Get approval history for a post
  app.get(
    "/posts/:postId/approvals",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Approvals"], summary: "Get approval history for a post" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.getHistory(request, reply)
  );

  // Get pending approvals for a reviewer
  app.get(
    "/approvals/pending",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Approvals"], summary: "Get pending approvals" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.getPending(request, reply)
  );
};
