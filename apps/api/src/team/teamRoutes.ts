/**
 * @file teamRoutes.ts
 * @description Fastify plugin registering team management endpoints.
 *   Resolves use cases from DI and delegates to handler methods.
 * @layer infrastructure
 */

import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { requireClientAuth } from "../auth/customerAuthMiddleware.js";
import { TOKENS } from "../infrastructure/container/types.js";
import type { InviteTeamMemberUseCase } from "@core/team/InviteTeamMemberUseCase.js";
import type { GetTeamMembersQuery } from "@core/team/GetTeamMembersQuery.js";
import type { UpdateTeamMemberRoleUseCase } from "@core/team/UpdateTeamMemberRoleUseCase.js";
import type { RemoveTeamMemberUseCase } from "@core/team/RemoveTeamMemberUseCase.js";
import type { UseCaseError } from "@core/application/UseCase.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { COMMON_ERRORS, RegisteredError, findErrorDefinition, type Result } from "@shared/types";

// --- Zod Schemas ---

const InviteBodySchema = z.object({
  accountId: z.string().uuid(),
  email: z.string().email(),
  name: z.string().min(1).max(200),
  role: z.enum(["MANAGER", "MEMBER", "VIEWER"]).optional(),
});

const ListQuerySchema = z.object({
  accountId: z.string().uuid(),
});

const MemberIdParamsSchema = z.object({
  id: z.string().uuid(),
});

const UpdateRoleBodySchema = z.object({
  newRole: z.enum(["OWNER", "MANAGER", "MEMBER", "VIEWER"]),
});

/**
 * @class TeamRouteHandler
 * @description Route handler for team management endpoints.
 *   All operations delegate to application-layer use cases. The Member who invites, changes a
 *   role or removes a Member is the principal of the access token, never a value of the request.
 */
class TeamRouteHandler extends BaseRouteHandler {
  protected routeName = "team";

  constructor(
    private readonly inviteUseCase: InviteTeamMemberUseCase,
    private readonly getQuery: GetTeamMembersQuery,
    private readonly updateRoleUseCase: UpdateTeamMemberRoleUseCase,
    private readonly removeUseCase: RemoveTeamMemberUseCase
  ) {
    super();
  }

  /**
   * @method listMembers
   * @description GET /team — Lists all team members for an account
   * @param request - The request, whose query carries the account id
   * @param reply - The reply the members are sent on
   */
  async listMembers(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      query: z.infer<typeof ListQuerySchema>;
    }>(ctx, { query: ListQuerySchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const result = await this.getQuery.execute({
      accountId: validation.value.query.accountId,
    });

    if (!result.ok) {
      return this.sendError(ctx, 500, result.error.message);
    }

    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method invite
   * @description POST /team/invite — Invites a new team member in the name of the signed-in
   *   Member; 409 when the e-mail is already a member of the account
   * @param request - The request, whose body carries the account, the e-mail, the name, and the
   *   optional role
   * @param reply - The reply the new member's id is sent on
   */
  async invite(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      body: z.infer<typeof InviteBodySchema>;
    }>(ctx, { body: InviteBodySchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const actorId = this.actorId(ctx);
    if (actorId === null) return;

    const body = validation.value.body;
    const result = await this.inviteUseCase.execute({
      accountId: body.accountId,
      email: body.email,
      name: body.name,
      ...(body.role !== undefined && { role: body.role }),
      invitedBy: actorId,
    });

    if (!result.ok) {
      const statusCode = result.error.code === "CONFLICT" ? 409 : 400;
      return this.sendError(ctx, statusCode, result.error.message);
    }

    this.sendSuccess(ctx, { id: result.value }, 201);
  }

  /**
   * @method updateRole
   * @description PATCH /team/:id/role — Updates a team member's role in the name of the
   *   signed-in Member. The id is checked before the body, so a request with both wrong answers
   *   "Invalid member ID"
   * @param request - The request, whose params name the member and whose body carries the new
   *   role
   * @param reply - The reply the outcome is sent on
   */
  async updateRole(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const memberId = await this.memberIdParam(ctx);
    if (memberId === null) return;

    const validation = await this.validateRequest<{
      body: z.infer<typeof UpdateRoleBodySchema>;
    }>(ctx, { body: UpdateRoleBodySchema });

    if (!validation.ok) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const actorId = this.actorId(ctx);
    if (actorId === null) return;

    const result = await this.updateRoleUseCase.execute({
      memberId,
      newRoleName: validation.value.body.newRole,
      changerMemberId: actorId,
    });

    this.answerMemberChange(ctx, result, { updated: true });
  }

  /**
   * @method remove
   * @description DELETE /team/:id — Deactivates a team member in the name of the signed-in
   *   Member. The request needs no body, and one it carries is not read
   * @param request - The request, whose params name the member
   * @param reply - The reply the outcome is sent on
   */
  async remove(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const memberId = await this.memberIdParam(ctx);
    if (memberId === null) return;

    const actorId = this.actorId(ctx);
    if (actorId === null) return;

    const result = await this.removeUseCase.execute({ memberId, changerMemberId: actorId });

    this.answerMemberChange(ctx, result, { removed: true });
  }

  /** The signed-in Member's id, or null once the 401 of a request with no principal is sent. */
  private actorId({ request, reply }: RouteContext): string | null {
    const principal = request.customerUser;
    if (principal === undefined) {
      sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
      return null;
    }
    return principal.id;
  }

  /** The member id of the request's params, or null once its 400 is sent. */
  private async memberIdParam(ctx: RouteContext): Promise<string | null> {
    const validation = await this.validateRequest<{
      params: z.infer<typeof MemberIdParamsSchema>;
    }>(ctx, { params: MemberIdParamsSchema });

    if (!validation.ok) {
      this.sendError(ctx, 400, "Invalid member ID");
      return null;
    }

    return validation.value.params.id;
  }

  /**
   * Answers a member change: a failure with the status the error registry gives its code (500
   * for a code it does not hold) and its message, a success with the given body.
   */
  private answerMemberChange(
    ctx: RouteContext,
    result: Result<void, UseCaseError>,
    success: { updated: true } | { removed: true }
  ): void {
    if (!result.ok) {
      const status = findErrorDefinition(result.error.code)?.status ?? 500;
      return this.sendError(ctx, status, result.error.message);
    }

    this.sendSuccess(ctx, success);
  }
}

/**
 * @description Registers the team management routes under /team, each behind customer
 *   authentication, with the use cases resolved from the container.
 * @param app - The instance the routes are registered on
 */
export const teamRoutes: FastifyPluginAsync = async (app) => {
  const inviteUseCase = app.container.resolve<InviteTeamMemberUseCase>(
    TOKENS.InviteTeamMemberUseCase
  );
  const getQuery = app.container.resolve<GetTeamMembersQuery>(TOKENS.GetTeamMembersQuery);
  const updateRoleUseCase = app.container.resolve<UpdateTeamMemberRoleUseCase>(
    TOKENS.UpdateTeamMemberRoleUseCase
  );
  const removeUseCase = app.container.resolve<RemoveTeamMemberUseCase>(
    TOKENS.RemoveTeamMemberUseCase
  );

  const handler = new TeamRouteHandler(inviteUseCase, getQuery, updateRoleUseCase, removeUseCase);

  app.get(
    "/team",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Team"], summary: "List all team members for an account" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.listMembers(request, reply)
  );

  app.post(
    "/team/invite",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Team"], summary: "Invite a new team member" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.invite(request, reply)
  );

  app.patch(
    "/team/:id/role",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Team"], summary: "Update a team member role" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.updateRole(request, reply)
  );

  app.delete(
    "/team/:id",
    {
      preHandler: [requireClientAuth],
      schema: { tags: ["Team"], summary: "Remove a team member" },
    },
    (request: FastifyRequest, reply: FastifyReply) => handler.remove(request, reply)
  );
};
