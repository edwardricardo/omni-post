/**
 * @file TemplateCrudHandlers.ts
 * @description Route handlers for template CRUD operations including create, read,
 *              update, delete, duplicate, and compile endpoints.
 * @layer infrastructure
 */
import { FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import type { TemplateService } from "./templateService.js";
import type { Template } from "./templateTypes.js";
import { signedInMemberId } from "./signedInMemberId.js";
import {
  ProjectIdParamsSchema,
  TemplateIdParamsSchema,
  PlatformParamsSchema,
  GetTemplatesQuerySchema,
  CreateTemplateBodySchema,
  UpdateTemplateBodySchema,
  DuplicateTemplateBodySchema,
} from "./templateSchemas.js";

/**
 * Template CRUD Route Handler
 * Handles template listing, creation, update, deletion, duplication, compilation, and validation
 */
export class TemplateCrudHandler extends BaseRouteHandler {
  protected routeName = "template-crud";

  constructor(private readonly templateService: TemplateService) {
    super();
  }

  /**
   * @method getTemplates
   * @description Lists the templates of the project in the path. The category, platform, comma-separated tags and
   *              search query filters are passed to the service when present, with the page size and offset. Answers
   *              400 for invalid parameters and 500 when the service returns an error.
   * @param request - Fastify request carrying the route parameters
   * @param reply - Fastify reply the response is written to
   */
  async getTemplates(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof ProjectIdParamsSchema>;
      query: z.infer<typeof GetTemplatesQuerySchema>;
    }>(ctx, { params: ProjectIdParamsSchema, query: GetTemplatesQuerySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { params, query } = validation.value;
    const { category, platform, tags, search, limit, offset } = query;
    const filters = {
      ...(category && { category }),
      ...(platform && { platform }),
      ...(tags && { tags: tags.split(",") }),
      ...(search && { search }),
    };

    this.logInfo(ctx, "Fetching templates", { projectId: params.projectId, filters });
    const result = await this.templateService.getTemplates(params.projectId, filters, {
      limit,
      offset,
    });
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method createTemplate
   * @description Creates a template in the project in the path from the body. The category defaults to "general",
   *              platforms to an empty list, and the variables are always an empty list. Answers 201 with the template, 400 for
   *              invalid parameters and 500 when the service returns an error.
   * @param request - Fastify request carrying the route parameters
   * @param reply - Fastify reply the response is written to
   */
  async createTemplate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof ProjectIdParamsSchema>;
      body: z.infer<typeof CreateTemplateBodySchema>;
    }>(ctx, { params: ProjectIdParamsSchema, body: CreateTemplateBodySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const authorId = signedInMemberId(ctx);
    if (authorId === null) return;

    const { params, body } = validation.value;
    this.logInfo(ctx, "Creating template", { projectId: params.projectId });

    const templateData: Omit<Template, "id"> = {
      name: body.name,
      content: body.content,
      category: body.category || "general",
      variables: [],
      platforms: body.platforms || [],
      createdAt: new Date(),
      updatedAt: new Date(),
      ...(body.description && { description: body.description }),
      ...(body.tags && { tags: body.tags }),
    };

    const result = await this.templateService.createTemplate(
      params.projectId,
      templateData,
      authorId
    );
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    this.sendSuccess(ctx, result.value, 201);
  }

  /**
   * @method updateTemplate
   * @description Updates the template of the project in the path with the non-empty name, description, category,
   *              content, platforms and tags of the body. Answers 400 for invalid parameters, 404 when the service
   *              finds no such template and 500 when the service returns an error.
   * @param request - Fastify request carrying the route parameters
   * @param reply - Fastify reply the response is written to
   */
  async updateTemplate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof TemplateIdParamsSchema>;
      body: z.infer<typeof UpdateTemplateBodySchema>;
    }>(ctx, { params: TemplateIdParamsSchema, body: UpdateTemplateBodySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { params, body } = validation.value;
    this.logInfo(ctx, "Updating template", {
      projectId: params.projectId,
      templateId: params.templateId,
    });

    const updateData: Partial<Template> = {
      updatedAt: new Date(),
      ...(body.name && { name: body.name }),
      ...(body.description && { description: body.description }),
      ...(body.category && { category: body.category }),
      ...(body.content && { content: body.content }),
      ...(body.platforms && { platforms: body.platforms }),
      ...(body.tags && { tags: body.tags }),
    };

    const result = await this.templateService.updateTemplate(
      params.projectId,
      params.templateId,
      updateData
    );
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    if (!result.value) return this.sendError(ctx, 404, "Template not found");
    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method deleteTemplate
   * @description Deletes the template of the project in the path through the service. Answers 400 for invalid
   *              parameters, 404 when the service reports nothing was deleted and 500 when it returns an error.
   * @param request - Fastify request carrying the route parameters
   * @param reply - Fastify reply the response is written to
   */
  async deleteTemplate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateParams<z.infer<typeof TemplateIdParamsSchema>>(
      ctx,
      TemplateIdParamsSchema
    );
    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { projectId, templateId } = validation.value;
    this.logInfo(ctx, "Deleting template", { projectId, templateId });
    const result = await this.templateService.deleteTemplate(projectId, templateId);
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    if (!result.value) return this.sendError(ctx, 404, "Template not found");
    this.sendSuccess(ctx, { message: "Template deleted successfully" });
  }

  /**
   * @method duplicateTemplate
   * @description Duplicates the template of the project in the path, under the name of the body when given. Answers
   *              201 with the copy, 400 for invalid parameters, 404 when the original is not found and 500 when the
   *              service returns an error.
   * @param request - Fastify request carrying the route parameters
   * @param reply - Fastify reply the response is written to
   */
  async duplicateTemplate(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateRequest<{
      params: z.infer<typeof TemplateIdParamsSchema>;
      body: z.infer<typeof DuplicateTemplateBodySchema>;
    }>(ctx, { params: TemplateIdParamsSchema, body: DuplicateTemplateBodySchema });

    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const authorId = signedInMemberId(ctx);
    if (authorId === null) return;

    const { params, body } = validation.value;
    this.logInfo(ctx, "Duplicating template", {
      projectId: params.projectId,
      templateId: params.templateId,
      newName: body.name,
    });
    const result = await this.templateService.duplicateTemplate(
      params.projectId,
      params.templateId,
      authorId,
      body.name
    );
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    if (!result.value) return this.sendError(ctx, 404, "Template not found");
    this.sendSuccess(ctx, result.value, 201);
  }

  /**
   * @method getPlatformLimits
   * @description Returns the content limits of the platform in the path. Answers 400 for invalid parameters, 404
   *              when the platform is not supported and 500 when the service returns an error.
   * @param request - Fastify request carrying the route parameters
   * @param reply - Fastify reply the response is written to
   */
  async getPlatformLimits(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    const validation = await this.validateParams<z.infer<typeof PlatformParamsSchema>>(
      ctx,
      PlatformParamsSchema
    );
    if (!validation.ok) return this.sendError(ctx, 400, "Invalid request parameters");

    const { platform } = validation.value;
    this.logInfo(ctx, "Fetching platform limits", { platform });
    const result = await this.templateService.getPlatformLimits(platform);
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    if (!result.value) return this.sendError(ctx, 404, "Platform not supported");
    this.sendSuccess(ctx, result.value);
  }

  /**
   * @method getSupportedPlatforms
   * @description Returns the names of the supported platforms. Answers 500 when the service returns an error.
   * @param request - Fastify request
   * @param reply - Fastify reply the response is written to
   */
  async getSupportedPlatforms(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };
    this.logInfo(ctx, "Fetching supported platforms");
    const result = await this.templateService.getSupportedPlatforms();
    if (!result.ok) return this.sendError(ctx, 500, result.error);
    this.sendSuccess(ctx, result.value);
  }
}
