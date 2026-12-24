/**
 * @file adminUserRoutes.ts
 * @description Admin CRUD endpoints for managing AdminUser records.
 *              Protected by admin authentication with role-based access control.
 *              The reads go through AdminUserAdminService and each write through its use case,
 *              which the composition root passes as an option and which records the acting
 *              administrator. Who may change a role, and that nobody deactivates itself, is
 *              decided here, where the request's principal is known.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import type { UseCaseError } from "@core/application/UseCase.js";
import type {
  CreateAdministratorUseCase,
  DeactivateAdministratorUseCase,
  ReactivateAdministratorUseCase,
  UpdateAdministratorUseCase,
} from "@core/auth";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import { requireAdminAuth } from "./auth/adminAuthMiddleware.js";
import { requirePermission } from "../auth/rbacMiddleware.js";
import { Permission } from "@core/domain/auth/Permission.js";
import type { AdminAuthService } from "./auth/AdminAuthService.js";
import type { AdminUserAdminService } from "./AdminUserAdminService.js";
import type { EmailPort } from "@core/domain/repositories/EmailPort.js";
import type { PlatformCredentialService } from "@core/security/PlatformCredentialService.js";
import { TOKENS } from "../infrastructure/container/types.js";
import { passwordResetEmail } from "../infrastructure/email/templates/emailTemplates.js";
import { createLogger } from "../lib/logger.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";

const adminUserLogger = createLogger("admin-users");

// --- Zod Schemas ---

const IdParamsSchema = z.object({
  id: z.string().min(1),
});

const CreateAdminUserSchema = z.object({
  email: z.string().email().max(255),
  name: z.string().min(1).max(200),
  role: z.enum(["ADMIN", "SUPPORT"]),
  password: z.string().min(8).max(128).optional(),
});

const UpdateAdminUserSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  email: z.string().email().max(255).optional(),
  role: z.string().min(1).max(50).optional(),
  department: z.string().max(200).nullable().optional(),
  team: z.string().max(200).nullable().optional(),
  avatarUrl: z.string().url().max(2048).nullable().optional(),
});

/** The use cases that write administrators, the options of the route plugin. */
export interface AdministratorManagement {
  readonly createAdministrator: Pick<CreateAdministratorUseCase, "execute">;
  readonly updateAdministrator: Pick<UpdateAdministratorUseCase, "execute">;
  readonly deactivateAdministrator: Pick<DeactivateAdministratorUseCase, "execute">;
  readonly reactivateAdministrator: Pick<ReactivateAdministratorUseCase, "execute">;
}

/** The status and the text a refusal of a use case is answered with, by its code. */
type RefusalAnswers = Readonly<Record<string, readonly [status: number, message: string]>>;

const NOT_FOUND_ANSWER = [404, "Admin user not found"] as const;
const EMAIL_IN_USE_ANSWER = [409, "An admin user with this email already exists"] as const;

// --- Handler ---

class AdminUserHandler extends BaseRouteHandler {
  protected routeName = "admin-users";

  constructor(
    private readonly management: AdministratorManagement,
    private readonly adminUserService: AdminUserAdminService,
    private readonly adminAuthService: AdminAuthService,
    private readonly emailPort: EmailPort,
    private readonly credentialService: PlatformCredentialService
  ) {
    super();
  }

  /** The acting administrator's id, or null once the 401 of a request with no principal is sent. */
  private actorId({ request, reply }: RouteContext): string | null {
    const actorId = request.auth?.user.id;
    if (actorId === undefined) {
      sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.UNAUTHORIZED), request.log);
      return null;
    }
    return actorId;
  }

  /**
   * Answers what a use case refused: with the action's own status and text for a code it lists, and
   * with a 500 for any other. The line names the failure's cause by type and never by its message,
   * since a message of the data layer can quote the values of a write, a password's hash included.
   */
  private refuse(
    ctx: RouteContext,
    action: string,
    error: UseCaseError,
    answers: RefusalAnswers
  ): void {
    const answer = answers[error.code];
    if (answer !== undefined) {
      return this.sendError(ctx, ...answer);
    }
    this.logError(ctx, `Failed to ${action} admin user`, {
      code: error.code,
      ...(error.originalError !== undefined && { cause: error.originalError.name }),
    });
    return this.sendError(ctx, 500, "Internal server error");
  }

  /**
   * @method listUsers
   * @description Returns all AdminUser records with safe fields (no password hashes).
   * @param request - Fastify request
   * @param reply - Fastify reply
   */
  async listUsers(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    try {
      const all = await this.adminUserService.list();
      const users = all.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        isActive: u.isActive,
        mfaEnabled: u.mfaEnabled,
        lastLoginAt: u.lastLoginAt,
        createdAt: u.createdAt,
      }));
      return this.sendSuccess(ctx, { users });
    } catch (error: unknown) {
      this.logError(ctx, "Failed to list admin users", {
        error: error instanceof Error ? error.message : String(error),
      });
      return this.sendError(ctx, 500, "Internal server error");
    }
  }

  /**
   * @method createUser
   * @description Creates a new AdminUser. Generates random password if none provided.
   * @param request - Fastify request with CreateAdminUserSchema body
   * @param reply - Fastify reply
   */
  async createUser(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const bodyResult = CreateAdminUserSchema.safeParse(request.body);
    if (!bodyResult.success) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const actorId = this.actorId(ctx);
    if (actorId === null) return;

    const { email, name, role, password } = bodyResult.data;
    const result = await this.management.createAdministrator.execute({
      actorId,
      email,
      name,
      role,
      ...(password !== undefined && { password }),
    });
    if (!result.ok) {
      return this.refuse(ctx, "create", result.error, {
        [COMMON_ERRORS.CONFLICT.code]: EMAIL_IN_USE_ANSWER,
        [COMMON_ERRORS.VALIDATION_FAILED.code]: [400, `Invalid role: ${role}`],
      });
    }

    const { administrator: user, temporaryPassword } = result.value;
    return this.sendSuccess(
      ctx,
      {
        user: { id: user.id, email: user.email, name: user.name, role: user.role },
        temporaryPassword,
      },
      201
    );
  }

  /**
   * @method updateUser
   * @description Updates an AdminUser. Role changes require SUPER_ADMIN and cannot target self.
   * @param request - Fastify request with id param and UpdateAdminUserSchema body
   * @param reply - Fastify reply
   */
  async updateUser(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsResult = IdParamsSchema.safeParse(request.params);
    if (!paramsResult.success) {
      return this.sendError(ctx, 400, "Invalid parameters");
    }

    const bodyResult = UpdateAdminUserSchema.safeParse(request.body);
    if (!bodyResult.success) {
      return this.sendError(ctx, 400, "Invalid request body");
    }

    const { id } = paramsResult.data;
    const updates = bodyResult.data;
    const actorId = this.actorId(ctx);
    if (actorId === null) return;

    // Role change requires SUPER_ADMIN and cannot target self.
    if (updates.role !== undefined) {
      if (request.auth?.user.role !== "SUPER_ADMIN") {
        return this.sendError(ctx, 403, "Only SUPER_ADMIN can change user roles");
      }
      if (id === actorId) {
        return this.sendError(ctx, 400, "Cannot change your own role");
      }
    }

    const result = await this.management.updateAdministrator.execute({
      actorId,
      administratorId: id,
      changes: {
        ...(updates.name !== undefined && { name: updates.name }),
        ...(updates.email !== undefined && { email: updates.email }),
        ...(updates.role !== undefined && { role: updates.role }),
        ...(updates.department !== undefined && { department: updates.department }),
        ...(updates.team !== undefined && { team: updates.team }),
        ...(updates.avatarUrl !== undefined && { avatarUrl: updates.avatarUrl }),
      },
    });
    if (!result.ok) {
      return this.refuse(ctx, "update", result.error, {
        [COMMON_ERRORS.CONFLICT.code]: EMAIL_IN_USE_ANSWER,
        [COMMON_ERRORS.VALIDATION_FAILED.code]: [400, `Invalid role: ${updates.role}`],
        [COMMON_ERRORS.NOT_FOUND.code]: NOT_FOUND_ANSWER,
      });
    }

    const user = result.value;
    return this.sendSuccess(ctx, {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isActive: user.isActive,
        department: user.department,
        team: user.team,
        avatarUrl: user.avatarUrl,
        updatedAt: user.updatedAt,
      },
    });
  }

  /**
   * @method deactivateUser
   * @description Soft-deletes an AdminUser by setting isActive=false.
   *              Cannot deactivate self or the last active SUPER_ADMIN.
   * @param request - Fastify request with id param
   * @param reply - Fastify reply
   */
  async deactivateUser(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsResult = IdParamsSchema.safeParse(request.params);
    if (!paramsResult.success) {
      return this.sendError(ctx, 400, "Invalid parameters");
    }

    const { id } = paramsResult.data;
    const actorId = this.actorId(ctx);
    if (actorId === null) return;
    if (id === actorId) {
      return this.sendError(ctx, 400, "Cannot deactivate yourself");
    }

    const result = await this.management.deactivateAdministrator.execute({
      actorId,
      administratorId: id,
    });
    if (!result.ok) {
      return this.refuse(ctx, "deactivate", result.error, {
        [COMMON_ERRORS.NOT_FOUND.code]: NOT_FOUND_ANSWER,
        [COMMON_ERRORS.CONFLICT.code]: [400, "User is already inactive"],
        [COMMON_ERRORS.FORBIDDEN.code]: [400, "Cannot deactivate the last active SUPER_ADMIN"],
      });
    }

    const user = result.value;
    return this.sendSuccess(ctx, {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isActive: user.isActive,
      },
    });
  }

  /**
   * @method activateUser
   * @description Reactivates an AdminUser by setting isActive=true.
   * @param request - Fastify request with id param
   * @param reply - Fastify reply
   */
  async activateUser(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsResult = IdParamsSchema.safeParse(request.params);
    if (!paramsResult.success) {
      return this.sendError(ctx, 400, "Invalid parameters");
    }

    const actorId = this.actorId(ctx);
    if (actorId === null) return;

    const result = await this.management.reactivateAdministrator.execute({
      actorId,
      administratorId: paramsResult.data.id,
    });
    if (!result.ok) {
      return this.refuse(ctx, "activate", result.error, {
        [COMMON_ERRORS.NOT_FOUND.code]: NOT_FOUND_ANSWER,
        [COMMON_ERRORS.CONFLICT.code]: [400, "User is already active"],
      });
    }

    const user = result.value;
    return this.sendSuccess(ctx, {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        isActive: user.isActive,
      },
    });
  }

  /**
   * @method resetUserPassword
   * @description Initiates a password reset for another admin user by generating
   *   a reset token and sending an email with a link.
   * @param request - Fastify request with id param
   * @param reply - Fastify reply
   */
  async resetUserPassword(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const paramsResult = IdParamsSchema.safeParse(request.params);
    if (!paramsResult.success) {
      return this.sendError(ctx, 400, "Invalid parameters");
    }

    const { id } = paramsResult.data;
    const requestingUserId = request.auth?.user?.id;
    if (!requestingUserId) {
      return this.sendError(ctx, 401, "Authentication required");
    }

    if (id === requestingUserId) {
      return this.sendError(ctx, 400, "Use the change-password flow for your own account");
    }

    try {
      const targetResult = await this.adminUserService.findById(id);
      if (!targetResult.ok) {
        return this.sendError(ctx, 404, "Admin user not found");
      }

      const target: AdminUserDto = targetResult.value;
      if (!target.isActive) {
        return this.sendError(ctx, 400, "Cannot reset password for an inactive user");
      }

      const result = await this.adminAuthService.initiatePasswordReset(target.email);
      if (!result.ok) {
        return this.sendError(ctx, 500, "Failed to initiate password reset");
      }

      const resetToken = result.value;
      const adminUrlResult = await this.credentialService.getCredential("PLATFORM", "adminUrl");
      const adminUrl = (adminUrlResult.ok && adminUrlResult.value) || "http://localhost:3100";
      const resetUrl = `${adminUrl}/reset-password?token=${resetToken}`;

      const emailContent = await passwordResetEmail({
        userName: target.name,
        resetUrl,
      });

      const emailResult = await this.emailPort.send({
        to: [target.email],
        subject: emailContent.subject,
        body: `Password reset requested. Visit: ${resetUrl}`,
        html: emailContent.html,
      });

      if (!emailResult.ok) {
        adminUserLogger.warn(
          { err: emailResult.error, userId: id },
          "Password reset email delivery failed"
        );
      }

      this.logInfo(ctx, "Password reset initiated", { targetUserId: id });
      return this.sendSuccess(ctx, { message: "Password reset email sent" });
    } catch (error: unknown) {
      this.logError(ctx, "Failed to reset user password", {
        error: error instanceof Error ? error.message : String(error),
      });
      return this.sendError(ctx, 500, "Internal server error");
    }
  }
}

// --- Plugin ---

const adminUserRoutes: FastifyPluginAsync<AdministratorManagement> = async (
  fastify,
  management
) => {
  const container = fastify.container!;
  const handler = new AdminUserHandler(
    management,
    container.resolve<AdminUserAdminService>(TOKENS.AdminUserAdminService),
    container.resolve<AdminAuthService>(TOKENS.AdminAuthService),
    container.resolve<EmailPort>(TOKENS.EmailPort),
    container.resolve<PlatformCredentialService>(TOKENS.PlatformCredentialService)
  );

  fastify.get(
    "/admin/users",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.USER_READ)],
      schema: { tags: ["Admin Users"], summary: "List all admin users" },
    },
    async (request, reply) => handler.listUsers(request, reply)
  );

  fastify.post(
    "/admin/users",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.USER_MANAGE)],
      schema: { tags: ["Admin Users"], summary: "Create admin user" },
    },
    async (request, reply) => handler.createUser(request, reply)
  );

  fastify.put(
    "/admin/users/:id",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.USER_MANAGE)],
      schema: { tags: ["Admin Users"], summary: "Update admin user" },
    },
    async (request, reply) => handler.updateUser(request, reply)
  );

  fastify.post(
    "/admin/users/:id/deactivate",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.USER_MANAGE)],
      schema: { tags: ["Admin Users"], summary: "Deactivate admin user" },
    },
    async (request, reply) => handler.deactivateUser(request, reply)
  );

  fastify.post(
    "/admin/users/:id/activate",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.USER_MANAGE)],
      schema: { tags: ["Admin Users"], summary: "Activate admin user" },
    },
    async (request, reply) => handler.activateUser(request, reply)
  );

  fastify.post(
    "/admin/users/:id/password-reset",
    {
      preHandler: [requireAdminAuth, requirePermission(Permission.USER_MANAGE)],
      schema: { tags: ["Admin Users"], summary: "Reset admin user password via email" },
    },
    async (request, reply) => handler.resetUserPassword(request, reply)
  );
};

export { adminUserRoutes };
