/**
 * @file templateService.ts
 * @description Core template service providing CRUD operations, duplication, and compilation
 *              with delegated version management and A/B testing via sub-services.
 * @layer infrastructure
 */
import { type Prisma, type PrismaClient } from "@infra/prisma";
import { BaseService } from "../services/BaseService.js";
import { ServerTemplateEngine } from "../lib/templates/ServerTemplateEngine.js";
import { AppError } from "../lib/errors/AppError.js";
import { Result } from "@shared/types";
import type {
  Template,
  TemplateVersion,
  ABTest,
  ABTestConfig,
  TemplateFilters,
  PaginationOptions,
} from "./templateTypes.js";
import {
  mapToTemplate,
  TemplateVersionService,
  type NewTemplateVersion,
} from "./TemplateVersionService.js";
import { TemplateABTestService } from "./TemplateABTestService.js";

export class TemplateService extends BaseService {
  private readonly versionService: TemplateVersionService;
  private readonly abTestService: TemplateABTestService;
  private readonly templateEngine: ServerTemplateEngine;

  constructor(private readonly prisma: PrismaClient) {
    super("TemplateService");
    this.versionService = new TemplateVersionService(this.prisma);
    this.abTestService = new TemplateABTestService(this.prisma);
    this.templateEngine = new ServerTemplateEngine(this.prisma);
  }

  // ---------------------------------------------------------------------------
  // CRUD
  // ---------------------------------------------------------------------------

  /**
   * @method getTemplates
   * @description Lists the non-deleted templates of a project, newest update first. Applies the category, platform,
   *              tag (any match) and case-insensitive search (name, description, content) filters when given.
   * @param projectId - Project that owns the templates
   * @param filters - Optional category, platform, tags and search filters
   * @param pagination - Page size and offset; defaults to 50 and 0
   * @returns A Result carrying the templates of the page, or the error message on failure
   */
  async getTemplates(
    projectId: string,
    filters: TemplateFilters = {},
    pagination: PaginationOptions = { limit: 50, offset: 0 }
  ): Promise<Result<Template[], string>> {
    return this.executeWithErrorHandling(
      {
        operation: "getTemplates",
        metadata: { projectId, filters, pagination },
      },
      async () => {
        const where: Prisma.TemplateWhereInput = {
          projectId,
          deletedAt: null,
        };

        if (filters.category) {
          where.category = filters.category;
        }

        if (filters.platform) {
          where.platforms = {
            has: filters.platform,
          };
        }

        if (filters.tags && filters.tags.length > 0) {
          where.tags = {
            hasSome: filters.tags,
          };
        }

        if (filters.search) {
          where.OR = [
            { name: { contains: filters.search, mode: "insensitive" } },
            { description: { contains: filters.search, mode: "insensitive" } },
            { content: { contains: filters.search, mode: "insensitive" } },
          ];
        }

        const templates = await this.prisma.template.findMany({
          where,
          orderBy: { updatedAt: "desc" },
          take: pagination.limit,
          skip: pagination.offset,
          include: {
            project: {
              select: { id: true, name: true },
            },
            versions: {
              where: { isActive: true },
              take: 1,
            },
          },
        });

        return templates.map(mapToTemplate);
      }
    );
  }

  /**
   * @method getTemplate
   * @description Reads one non-deleted template of a project with all its versions, newest version first.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @returns A Result carrying the template, null when the project has no such template, or the error message on failure
   */
  async getTemplate(
    projectId: string,
    templateId: string
  ): Promise<Result<Template | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "getTemplate",
        metadata: { projectId, templateId },
      },
      async () => {
        const template = await this.prisma.template.findFirst({
          where: {
            id: templateId,
            projectId,
            deletedAt: null,
          },
          include: {
            versions: {
              orderBy: { version: "desc" },
            },
          },
        });

        return template ? mapToTemplate(template) : null;
      }
    );
  }

  /**
   * @method createTemplate
   * @description Creates a template in an existing, non-deleted project under that project's account and writes
   *              its first version as the active version on the main branch, signed with the Member who creates it.
   * @param projectId - Project that will own the template
   * @param templateData - Template fields without the id; missing variables, variants and tags default to empty,
   *                       the version to 1 and the timestamps to now
   * @param authorId - The Member who creates the template
   * @returns A Result carrying the created template, or the error message when the project does not exist, the
   *          first version cannot be written or the operation threw
   */
  async createTemplate(
    projectId: string,
    templateData: Omit<Template, "id">,
    authorId: string
  ): Promise<Result<Template, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "createTemplate",
        metadata: { projectId, templateName: templateData.name },
      },
      async () => {
        const project = await this.prisma.project.findFirst({
          where: { id: projectId, deletedAt: null },
        });

        if (!project) {
          throw AppError.notFound("Project");
        }

        const template = await this.prisma.template.create({
          data: {
            projectId,
            accountId: project.accountId,
            name: templateData.name,
            ...(templateData.description !== undefined && {
              description: templateData.description,
            }),
            category: templateData.category,
            content: templateData.content,
            variables: (templateData.variables || []) as unknown as Prisma.InputJsonValue,
            platforms: templateData.platforms,
            variants: (templateData.variants || []) as unknown as Prisma.InputJsonValue,
            tags: templateData.tags || [],
            version: templateData.version || 1,
            createdAt: templateData.createdAt || new Date(),
            updatedAt: templateData.updatedAt || new Date(),
          },
          include: {
            versions: true,
          },
        });

        // Create initial version
        const versionResult = await this.versionService.createTemplateVersion(
          projectId,
          template.id,
          {
            templateId: template.id,
            version: 1,
            content: template.content,
            variables: (templateData.variables || []).map((v) => v.name),
            platforms: template.platforms,
            tags: template.tags,
            changeLog: "Initial version",
            isActive: true,
            branchName: "main",
            commitMessage: "Initial template creation",
          },
          authorId
        );

        if (!versionResult.ok) {
          throw AppError.internal(`Failed to create initial version: ${versionResult.error}`);
        }

        return mapToTemplate(template);
      }
    );
  }

  /**
   * @method updateTemplate
   * @description Applies the fields present in the update data to a non-deleted template of the project and
   *              increments its version number. Tags are replaced only when a non-empty list is given.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @param updateData - Fields to change; absent fields are left as they are
   * @returns A Result carrying the updated template, null when the project has no such template, or the error message on failure
   */
  async updateTemplate(
    projectId: string,
    templateId: string,
    updateData: Partial<Template>
  ): Promise<Result<Template | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "updateTemplate",
        metadata: { projectId, templateId },
      },
      async () => {
        const existingTemplate = await this.prisma.template.findFirst({
          where: {
            id: templateId,
            projectId,
            deletedAt: null,
          },
        });

        if (!existingTemplate) {
          return null;
        }

        const template = await this.prisma.template.update({
          where: { id: templateId },
          data: {
            ...(updateData.name !== undefined && { name: updateData.name }),
            ...(updateData.description !== undefined && { description: updateData.description }),
            ...(updateData.category !== undefined && { category: updateData.category }),
            ...(updateData.content !== undefined && { content: updateData.content }),
            ...(updateData.variables !== undefined && {
              variables: (updateData.variables || []) as unknown as Prisma.InputJsonValue,
            }),
            ...(updateData.platforms !== undefined && { platforms: updateData.platforms }),
            ...(updateData.variants !== undefined && {
              variants: (updateData.variants || []) as unknown as Prisma.InputJsonValue,
            }),
            ...(updateData.tags && { tags: updateData.tags }),
            version: (existingTemplate.version || 0) + 1,
            updatedAt: updateData.updatedAt || new Date(),
          },
          include: {
            versions: true,
          },
        });

        return mapToTemplate(template);
      }
    );
  }

  /**
   * @method deleteTemplate
   * @description Soft-deletes a non-deleted template of the project by setting its deletion timestamp.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @returns A Result carrying true when the template was deleted, false when the project has no such template, or the error message on failure
   */
  async deleteTemplate(projectId: string, templateId: string): Promise<Result<boolean, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "deleteTemplate",
        metadata: { projectId, templateId },
      },
      async () => {
        const template = await this.prisma.template.findFirst({
          where: {
            id: templateId,
            projectId,
            deletedAt: null,
          },
        });

        if (!template) {
          return false;
        }

        await this.prisma.template.update({
          where: { id: templateId },
          data: {
            deletedAt: new Date(),
          },
        });

        return true;
      }
    );
  }

  /**
   * @method duplicateTemplate
   * @description Creates a new template in the same project from an existing one, through createTemplate, so the
   *              copy gets its own first version.
   * @param projectId - Project that owns the template
   * @param templateId - Template to copy
   * @param authorId - The Member who copies it
   * @param newName - Name of the copy; defaults to the original name followed by " (Copy)"
   * @returns A Result carrying the copy, null when the project has no such template, or the error message on failure
   */
  async duplicateTemplate(
    projectId: string,
    templateId: string,
    authorId: string,
    newName?: string
  ): Promise<Result<Template | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "duplicateTemplate",
        metadata: { projectId, templateId, newName },
      },
      async () => {
        const originalTemplateResult = await this.getTemplate(projectId, templateId);

        if (!originalTemplateResult.ok) {
          throw AppError.internal(`Failed to get template: ${originalTemplateResult.error}`);
        }

        if (!originalTemplateResult.value) {
          return null;
        }

        const originalTemplate = originalTemplateResult.value;

        const duplicatedResult = await this.createTemplate(
          projectId,
          {
            ...originalTemplate,
            name: newName || `${originalTemplate.name} (Copy)`,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          authorId
        );

        if (!duplicatedResult.ok) {
          throw AppError.internal(`Failed to create duplicate: ${duplicatedResult.error}`);
        }

        return duplicatedResult.value;
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Compilation
  // ---------------------------------------------------------------------------

  /**
   * @method compileTemplateWithComponents
   * @description Loads the template and compiles it, with its components, for each of its platforms. The project id
   *              and name are added to the context under `project`; keys of a `project` object already in the context win.
   * @param projectId - Project that owns the template
   * @param templateId - Template to compile
   * @param context - Variables available to the template
   * @returns A Result carrying one compilation result per platform, null when the project has no such template, or
   *          the error message when the project is missing or the compilation threw
   */
  async compileTemplateWithComponents(
    projectId: string,
    templateId: string,
    context: Record<string, unknown>
  ): Promise<Result<any, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "compileTemplateWithComponents",
        metadata: { projectId, templateId },
      },
      async () => {
        const templateResult = await this.getTemplate(projectId, templateId);

        if (!templateResult.ok) {
          throw AppError.internal(`Failed to get template: ${templateResult.error}`);
        }

        if (!templateResult.value) {
          return null;
        }

        const template = templateResult.value;

        const project = await this.prisma.project.findFirst({
          where: { id: projectId, deletedAt: null },
          select: { id: true, name: true },
        });

        if (!project) {
          throw AppError.notFound("Project");
        }

        const enhancedContext = {
          ...context,
          project: {
            id: project.id,
            name: project.name,
            ...((context.project as object) || {}),
          },
        };

        return await this.templateEngine.compileTemplateWithComponents(template, enhancedContext);
      }
    );
  }

  /**
   * @method getPlatformLimits
   * @description Reads the content limits of a platform from the template engine.
   * @param platform - Platform name
   * @returns A Result carrying the platform limits, null when the platform is not configured, or the error message on failure
   */
  async getPlatformLimits(platform: string): Promise<Result<any, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "getPlatformLimits",
        metadata: { platform },
      },
      async () => {
        return this.templateEngine.getPlatformLimits(platform);
      }
    );
  }

  /**
   * @method getSupportedPlatforms
   * @description Lists the platforms the template engine has limits for.
   * @returns A Result carrying the platform names, or the error message on failure
   */
  async getSupportedPlatforms(): Promise<Result<string[], string>> {
    return this.executeWithErrorHandling(
      {
        operation: "getSupportedPlatforms",
      },
      async () => {
        return this.templateEngine.getSupportedPlatforms();
      }
    );
  }

  // ---------------------------------------------------------------------------
  // Version management — delegated to TemplateVersionService
  // ---------------------------------------------------------------------------

  /**
   * @method getTemplateVersions
   * @description Delegates to the version service to list the versions of a project template.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @returns The version service's Result of the versions
   */
  async getTemplateVersions(
    projectId: string,
    templateId: string
  ): Promise<Result<TemplateVersion[], string>> {
    return this.versionService.getTemplateVersions(projectId, templateId);
  }

  /**
   * @method createTemplateVersion
   * @description Delegates to the version service to record a new version of a template.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @param versionData - Version fields without the id, the creation time and the author
   * @param authorId - The Member who makes the version
   * @returns The version service's Result of the created version, null when the template is not found
   */
  async createTemplateVersion(
    projectId: string,
    templateId: string,
    versionData: NewTemplateVersion,
    authorId: string
  ): Promise<Result<TemplateVersion | null, string>> {
    return this.versionService.createTemplateVersion(projectId, templateId, versionData, authorId);
  }

  /**
   * @method restoreTemplateVersion
   * @description Delegates to the version service to restore a template to one of its versions.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @param versionId - Version to restore
   * @param authorId - The Member who restores it
   * @returns The version service's Result of the restored template, null when the version is not found
   */
  async restoreTemplateVersion(
    projectId: string,
    templateId: string,
    versionId: string,
    authorId: string
  ): Promise<Result<Template | null, string>> {
    return this.versionService.restoreTemplateVersion(projectId, templateId, versionId, authorId);
  }

  // ---------------------------------------------------------------------------
  // A/B Testing — delegated to TemplateABTestService
  // ---------------------------------------------------------------------------

  /**
   * @method getABTests
   * @description Delegates to the A/B test service to list the tests of a project, optionally by status.
   * @param projectId - Project that owns the tests' templates
   * @param status - Optional status to filter by
   * @returns The A/B test service's Result of the tests
   */
  async getABTests(
    projectId: string,
    status?: ABTest["status"]
  ): Promise<Result<ABTest[], string>> {
    return this.abTestService.getABTests(projectId, status);
  }

  /**
   * @method createABTest
   * @description Delegates to the A/B test service to create a test for a template of the project.
   * @param projectId - Project that owns the template
   * @param testData - Name, optional description, template id and test configuration
   * @returns The A/B test service's Result of the created test
   */
  async createABTest(
    projectId: string,
    testData: {
      name: string;
      description?: string;
      templateId: string;
      config: ABTestConfig;
    }
  ): Promise<Result<ABTest, string>> {
    return this.abTestService.createABTest(projectId, testData);
  }

  /**
   * @method startABTest
   * @description Delegates to the A/B test service to start a test of the project.
   * @param projectId - Project that owns the test's template
   * @param testId - Test id
   * @returns The A/B test service's Result of the started test, null when the test is not found
   */
  async startABTest(projectId: string, testId: string): Promise<Result<ABTest | null, string>> {
    return this.abTestService.startABTest(projectId, testId);
  }

  /**
   * @method stopABTest
   * @description Delegates to the A/B test service to stop a test of the project.
   * @param projectId - Project that owns the test's template
   * @param testId - Test id
   * @returns The A/B test service's Result of the stopped test, null when the test is not found
   */
  async stopABTest(projectId: string, testId: string): Promise<Result<ABTest | null, string>> {
    return this.abTestService.stopABTest(projectId, testId);
  }
}
