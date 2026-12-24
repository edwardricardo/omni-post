/**
 * @file TemplateVersionService.ts
 * @description Template version history management: creating versions, retrieving history,
 *              restoring previous versions, and branch support with commit messages.
 * @layer infrastructure
 */
import type { PrismaClient } from "@infra/prisma";
import { BaseService } from "../services/BaseService.js";
import { COMMON_ERRORS, RegisteredError, Result } from "@shared/types";
import type { Template, TemplateVersion } from "./templateTypes.js";
import { AppError } from "../lib/errors/AppError.js";

/**
 * Maps a database template version record to the TemplateVersion interface.
 */
function mapToTemplateVersion(dbVersion: {
  id: string;
  templateId: string;
  version: number;
  content: string;
  variables: unknown;
  platforms: unknown;
  tags: unknown;
  changeLog: string;
  author: unknown;
  createdAt: Date;
  isActive: boolean;
  parentVersionId: string | null;
  branchName: string | null;
  commitMessage: string | null;
}): TemplateVersion {
  return {
    id: dbVersion.id,
    templateId: dbVersion.templateId,
    version: dbVersion.version,
    content: dbVersion.content,
    variables: (dbVersion.variables as TemplateVersion["variables"]) || [],
    platforms: (dbVersion.platforms as string[]) || [],
    tags: (dbVersion.tags as string[]) || [],
    changeLog: dbVersion.changeLog,
    author: dbVersion.author as TemplateVersion["author"],
    createdAt: dbVersion.createdAt,
    isActive: dbVersion.isActive,
    ...(dbVersion.parentVersionId != null ? { parentVersionId: dbVersion.parentVersionId } : {}),
    ...(dbVersion.branchName != null ? { branchName: dbVersion.branchName } : {}),
    ...(dbVersion.commitMessage != null ? { commitMessage: dbVersion.commitMessage } : {}),
  };
}

/**
 * @description Maps a database template record to the Template interface.
 * @param dbTemplate - The row as the client returns it
 * @returns The template, with an empty list for each list the row leaves out
 */
export function mapToTemplate(dbTemplate: Record<string, unknown>): Template {
  const t = dbTemplate as {
    id: string;
    name: string;
    description: string;
    category: string;
    content: string;
    variables: unknown;
    platforms: unknown;
    variants: unknown;
    tags: unknown;
    version: number;
    createdAt: Date;
    updatedAt: Date;
  };
  return {
    id: t.id,
    name: t.name,
    description: t.description,
    category: t.category,
    content: t.content,
    variables: (t.variables as Template["variables"]) || [],
    platforms: (t.platforms as string[]) || [],
    variants: (t.variants as Template["variants"]) || [],
    tags: (t.tags as string[]) || [],
    version: t.version,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

/** A version to write: its id, creation time and author are the service's to give. */
export type NewTemplateVersion = Omit<TemplateVersion, "id" | "createdAt" | "author">;

/** Writes, lists and restores the versions of the caller's Organization's templates. */
export class TemplateVersionService extends BaseService {
  constructor(private readonly prisma: PrismaClient) {
    super("TemplateVersionService");
  }

  /**
   * Whether the caller's Organization has this template in this project. A version names no
   * account, so the tenant guard covers the read of its template and not a read of the version.
   */
  private async ownsTemplate(projectId: string, templateId: string): Promise<boolean> {
    const template = await this.prisma.template.findFirst({
      where: { id: templateId, projectId, deletedAt: null },
      select: { id: true },
    });
    return template !== null;
  }

  /** The Member a version is signed with. */
  private async authorOf(memberId: string): Promise<TemplateVersion["author"]> {
    const member = await this.prisma.customerUser.findFirst({
      where: { id: memberId },
      select: { firstName: true, lastName: true },
    });
    if (member === null) {
      throw RegisteredError.of(COMMON_ERRORS.NOT_FOUND);
    }
    return { id: memberId, name: `${member.firstName} ${member.lastName}`.trim() };
  }

  /**
   * @method getTemplateVersions
   * @description Lists the versions of a template of the caller's Organization, newest first.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @returns The versions; an empty list when the Organization has no such template
   */
  async getTemplateVersions(
    projectId: string,
    templateId: string
  ): Promise<Result<TemplateVersion[], string>> {
    return this.executeWithErrorHandling(
      {
        operation: "getTemplateVersions",
        metadata: { projectId, templateId },
      },
      async () => {
        if (!(await this.ownsTemplate(projectId, templateId))) return [];

        const versions = await this.prisma.templateVersion.findMany({
          where: {
            template: {
              id: templateId,
              projectId,
              deletedAt: null,
            },
          },
          orderBy: { version: "desc" },
        });

        return versions.map(mapToTemplateVersion);
      }
    );
  }

  /**
   * @method createTemplateVersion
   * @description Writes a version of a template of the caller's Organization, signed with the
   *   Member who makes it. An active version deactivates the one active before it.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @param versionData - Version fields without the id, the creation time and the author
   * @param authorId - The Member who makes the version
   * @returns The version, or null when the Organization has no such template
   */
  async createTemplateVersion(
    projectId: string,
    templateId: string,
    versionData: NewTemplateVersion,
    authorId: string
  ): Promise<Result<TemplateVersion | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "createTemplateVersion",
        metadata: { projectId, templateId, version: versionData.version },
      },
      async () => {
        if (!(await this.ownsTemplate(projectId, templateId))) return null;
        const author = await this.authorOf(authorId);

        // Deactivate current active version
        if (versionData.isActive) {
          await this.prisma.templateVersion.updateMany({
            where: {
              templateId,
              isActive: true,
            },
            data: { isActive: false },
          });
        }

        const version = await this.prisma.templateVersion.create({
          data: {
            templateId,
            version: versionData.version,
            content: versionData.content,
            variables: versionData.variables,
            platforms: versionData.platforms,
            tags: versionData.tags,
            changeLog: versionData.changeLog,
            author,
            isActive: versionData.isActive,
            ...(versionData.parentVersionId !== undefined && {
              parentVersionId: versionData.parentVersionId,
            }),
            branchName: versionData.branchName || "main",
            ...(versionData.commitMessage !== undefined && {
              commitMessage: versionData.commitMessage,
            }),
            createdAt: new Date(),
          },
        });

        return mapToTemplateVersion(version);
      }
    );
  }

  /**
   * @method restoreTemplateVersion
   * @description Puts a version's content back on its template and records it as a new version,
   *   signed with the Member who restores it.
   * @param projectId - Project that owns the template
   * @param templateId - Template id
   * @param versionId - Version to restore
   * @param authorId - The Member who restores it
   * @returns The template, or null when the Organization has no such template or version
   */
  async restoreTemplateVersion(
    projectId: string,
    templateId: string,
    versionId: string,
    authorId: string
  ): Promise<Result<Template | null, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "restoreTemplateVersion",
        metadata: { projectId, templateId, versionId },
      },
      async () => {
        if (!(await this.ownsTemplate(projectId, templateId))) return null;

        const version = await this.prisma.templateVersion.findFirst({
          where: {
            id: versionId,
            template: {
              id: templateId,
              projectId,
              deletedAt: null,
            },
          },
        });

        if (!version) {
          return null;
        }

        // Update template with version content
        const template = await this.prisma.template.update({
          where: { id: templateId },
          data: {
            content: version.content,
            platforms: version.platforms,
            tags: version.tags,
            version: (version.version || 0) + 1,
            updatedAt: new Date(),
          },
          include: {
            versions: true,
          },
        });

        // Create new version from restored content
        const newVersionResult = await this.createTemplateVersion(
          projectId,
          templateId,
          {
            templateId,
            version: template.version,
            content: version.content,
            variables: version.variables,
            platforms: version.platforms,
            tags: version.tags,
            changeLog: `Restored from version ${version.version}`,
            isActive: true,
            branchName: version.branchName || "main",
            commitMessage: `Restore version ${version.version}`,
          },
          authorId
        );

        if (!newVersionResult.ok) {
          throw AppError.internal(`Failed to create restored version: ${newVersionResult.error}`);
        }

        return mapToTemplate(template);
      }
    );
  }
}
