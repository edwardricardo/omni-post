/**
 * @file TemplateVersionHandlers.ts
 * @description Route handlers for template versioning, usage tracking, and analytics
 *              endpoints including version history and restore operations.
 * @layer infrastructure
 */
import { FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import type { TemplateService } from "./templateService.js";
import type { templateAnalytics } from "./templateAnalytics.js";
import type { NewTemplateVersion } from "./TemplateVersionService.js";
import { signedInMemberId } from "./signedInMemberId.js";
import { sendProblem } from "../lib/errors/sendProblem.js";
import { COMMON_ERRORS, RegisteredError } from "@shared/types";
import {
  ProjectIdParamsSchema,
  TemplateIdParamsSchema,
  VersionIdParamsSchema,
  AnalyticsQuerySchema,
  CreateVersionBodySchema,
  TrackUsageBodySchema,
} from "./templateSchemas.js";

type TemplateAnalyticsService = typeof templateAnalytics;

interface TemplateUsageEvent {
  action: "VIEW" | "USE" | "COMPILE" | "LIKE" | "SHARE";
  timestamp: Date;
  context?: Record<string, unknown>;
  variantId?: string;
}

/**
 * Template Version and Analytics Route Handler
 * Handles version management, usage tracking, and analytics queries
 */
export class TemplateVersionHandler extends BaseRouteHandler {
  protected routeName = "template-version";

  constructor(
    private readonly templateService: TemplateService,
    private readonly templateAnalytics: TemplateAnalyticsService
  ) {
    super();
  }

  /**
   * @method getTemplateVersions
   * @description Lists the versions of a template; none for a template the Organization lacks.
   * @param request - The request, whose params name the project and the template
   * @param reply - The reply the versions are sent on
   */
  async getTemplateVersions(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateParams<z.infer<typeof TemplateIdParamsSchema>>(
      ctx,
      TemplateIdParamsSchema
    );
    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { projectId, templateId } = validation.value;
    this.logInfo(ctx, "Fetching template versions", { projectId, templateId });
    const result = await this.templateService.getTemplateVersions(projectId, templateId);
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method createTemplateVersion
   * @description Creates a version signed with the signed-in Member; 404 when the Organization
   *   has no such template.
   * @param request - The request, whose params name the template and whose body the content
   * @param reply - The reply the version is sent on
   */
  async createTemplateVersion(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof TemplateIdParamsSchema>;
      body: z.infer<typeof CreateVersionBodySchema>;
    }>(ctx, { params: TemplateIdParamsSchema, body: CreateVersionBodySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");
    const authorId = signedInMemberId(ctx);
    if (authorId === null) return;

    const { params, body } = validation.value;
    this.logInfo(ctx, "Creating template version", {
      projectId: params.projectId,
      templateId: params.templateId,
    });
    const versionData: NewTemplateVersion = {
      templateId: params.templateId,
      version: 0,
      content: body.content,
      variables: body.variables ? Object.keys(body.variables) : [],
      platforms: [],
      tags: [],
      changeLog: body.changes || "Version update",
      isActive: true,
      branchName: "main",
      commitMessage: body.changes || "Version update",
    };

    const result = await this.templateService.createTemplateVersion(
      params.projectId,
      params.templateId,
      versionData,
      authorId
    );
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    if (!result.value) {
      sendProblem(request, reply, RegisteredError.of(COMMON_ERRORS.NOT_FOUND), request.log);
      return;
    }
    this.sendSuccess(ctx, result.value, 201);
  }

  /**
   * @method restoreTemplateVersion
   * @description Restores a version in the name of the signed-in Member; 404 when the
   *   Organization has no such template or version.
   * @param request - The request, whose params name the template and the version
   * @param reply - The reply the template is sent on
   */
  async restoreTemplateVersion(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateParams<z.infer<typeof VersionIdParamsSchema>>(
      ctx,
      VersionIdParamsSchema
    );
    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");
    const authorId = signedInMemberId(ctx);
    if (authorId === null) return;

    const { projectId, templateId, versionId } = validation.value;
    this.logInfo(ctx, "Restoring template version", { projectId, templateId, versionId });
    const result = await this.templateService.restoreTemplateVersion(
      projectId,
      templateId,
      versionId,
      authorId
    );
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    if (!result.value) return this.sendError(ctx, 404, "Template or version not found");
    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method getTemplateAnalytics
   * @description Answers the usage analytics of a project's templates.
   * @param request - The request, whose params name the project and whose query filters
   * @param reply - The reply the analytics are sent on
   */
  async getTemplateAnalytics(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof ProjectIdParamsSchema>;
      query: z.infer<typeof AnalyticsQuerySchema>;
    }>(ctx, { params: ProjectIdParamsSchema, query: AnalyticsQuerySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { params, query } = validation.value;
    const filters = {
      ...(query.startDate && { startDate: new Date(query.startDate) }),
      ...(query.endDate && { endDate: new Date(query.endDate) }),
      ...(query.templateIds && { templateIds: query.templateIds.split(",") }),
    };

    this.logInfo(ctx, "Fetching template analytics", { projectId: params.projectId, filters });
    const analytics = await this.templateAnalytics.getTemplateAnalytics(params.projectId, filters);
    this.sendSuccess(ctx, analytics);
  }

  /**
   * @method trackTemplateUsage
   * @description Records one use of a template.
   * @param request - The request, whose params name the template and whose body the action
   * @param reply - The reply the outcome is sent on
   */
  async trackTemplateUsage(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof TemplateIdParamsSchema>;
      body: z.infer<typeof TrackUsageBodySchema>;
    }>(ctx, { params: TemplateIdParamsSchema, body: TrackUsageBodySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { params, body } = validation.value;
    this.logInfo(ctx, "Tracking template usage", {
      projectId: params.projectId,
      templateId: params.templateId,
      action: body.action,
    });

    const usageEvent: TemplateUsageEvent = {
      action: body.action,
      timestamp: new Date(),
      ...(body.context && { context: body.context }),
      ...(body.variantId && { variantId: body.variantId }),
    };

    await this.templateAnalytics.trackTemplateUsage(
      params.projectId,
      params.templateId,
      usageEvent
    );
    this.sendSuccess(ctx, { message: "Usage tracked successfully" });
  }
}
