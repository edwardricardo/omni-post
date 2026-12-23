/**
 * @file PrismaProjectQueryRepository.ts
 * @description Prisma adapter implementing ProjectQueryRepositoryPort (read-side).
 *              Receives PrismaClient via constructor injection. Returns flat domain DTOs.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import type {
  ProjectQueryRepositoryPort,
  ProjectQueryOptions,
  PostWithContent,
  MediaTypeCount,
  ChannelRefDto,
  PostExportRowDto,
} from "@core/domain/repositories/ProjectQueryRepository.js";
import type { ProjectDto, ChannelDto } from "@core/domain/repositories/ReadModelDtos.js";

/**
 * PrismaProjectQueryRepository
 *
 * Read-only Prisma adapter that returns flat domain DTOs.
 * Receives PrismaClient via constructor injection (DI-friendly).
 *
 * @example
 * const repo = new PrismaProjectQueryRepository(prisma);
 * const ids = await repo.getPostIds("proj-123");
 */
export class PrismaProjectQueryRepository implements ProjectQueryRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method getPostIds
   * @description Return all post IDs belonging to a project.
   *   Replaces the repeated `prisma.post.findMany({ select: { id: true } })` pattern.
   * @param projectId - The project's id
   * @returns The ids of the project's posts
   */
  async getPostIds(projectId: string): Promise<string[]> {
    const posts = await this.prisma.post.findMany({
      where: { projectId, deletedAt: null },
      select: { id: true },
    });
    return posts.map((p) => p.id);
  }

  /**
   * @method getPostsWithContent
   * @description Return posts with their localised content and media for a project.
   * @param projectId - The project's id
   * @param options - The paging and date options
   * @returns The posts with their content and media
   */
  async getPostsWithContent(
    projectId: string,
    options: ProjectQueryOptions = {}
  ): Promise<PostWithContent[]> {
    const rows = await this.prisma.post.findMany({
      where: { projectId, deletedAt: null },
      include: {
        contents: true,
        media: true,
      },
      ...(options.take !== undefined && { take: options.take }),
      ...(options.skip !== undefined && { skip: options.skip }),
      orderBy: options.orderBy ?? { createdAt: "desc" },
    });
    // Prisma rows are structurally compatible with the domain DTOs — safe cast.
    return rows as unknown as PostWithContent[];
  }

  /**
   * @method countPosts
   * @description Count all posts in a project.
   * @param projectId - The project's id
   * @returns How many posts the project holds
   */
  async countPosts(projectId: string): Promise<number> {
    return this.prisma.post.count({
      where: { projectId, deletedAt: null },
    });
  }

  /**
   * @method getByAccountId
   * @description Return all projects belonging to an account, ordered by createdAt desc.
   * @param accountId - The account's id
   * @returns The account's projects, newest first
   */
  async getByAccountId(accountId: string): Promise<ProjectDto[]> {
    const rows = await this.prisma.project.findMany({
      where: { accountId, deletedAt: null },
      orderBy: { createdAt: "desc" },
    });
    // Prisma crisisModeHistory is JsonValue, compatible with domain JsonValue — safe cast.
    return rows as unknown as ProjectDto[];
  }

  /**
   * @method countByAccountId
   * @description Count all projects belonging to an account.
   * @param accountId - The account's id
   * @returns How many projects the account holds
   */
  async countByAccountId(accountId: string): Promise<number> {
    return this.prisma.project.count({
      where: { accountId, deletedAt: null },
    });
  }

  /**
   * @method getMediaCountsByAccount
   * @description Return media-attachment counts grouped by type across an account's projects.
   * @param accountId - The account's id
   * @returns The count of media attachments per type
   */
  async getMediaCountsByAccount(accountId: string): Promise<MediaTypeCount[]> {
    const groups = await this.prisma.postMedia.groupBy({
      by: ["type"],
      where: { post: { deletedAt: null, project: { accountId, deletedAt: null } } },
      _count: { id: true },
    });
    return groups.map((group) => ({ type: group.type, count: group._count.id }));
  }

  /**
   * @method findById
   * @description Return a single project by ID, or null if not found.
   * @param projectId - The project's id
   * @returns The project, or null when none has that id
   */
  async findById(projectId: string): Promise<ProjectDto | null> {
    // findFirst (not findUnique): a soft-deleted project must read as absent, and
    // `deletedAt` is not a unique column so it cannot go in a findUnique where.
    const row = await this.prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
    });
    return row ? (row as unknown as ProjectDto) : null;
  }

  /**
   * @method getProjectAccess
   * @description Return whether the given account owns the given project.
   * @param accountId - The account's id
   * @param projectId - The project's id
   * @returns True when the account owns the project
   */
  async getProjectAccess(accountId: string, projectId: string): Promise<boolean> {
    // Access gate for 11 analytics routes: a soft-deleted project must deny access
    // so its analytics can no longer be read or exported after deletion.
    const count = await this.prisma.project.count({
      where: { id: projectId, accountId, deletedAt: null },
    });
    return count > 0;
  }

  /**
   * @method getChannelsByProject
   * @description Return all channels belonging to a project as flat DTOs.
   * @param projectId - The project's id
   * @returns The project's channels
   */
  async getChannelsByProject(projectId: string): Promise<ChannelDto[]> {
    const rows = await this.prisma.channel.findMany({
      where: { projectId, deletedAt: null },
    });
    // Prisma enum values are identical string literals at runtime — safe cast.
    return rows as unknown as ChannelDto[];
  }

  /**
   * @method listChannelRefsByProject
   * @description Return a project's live channels as narrow references.
   *
   *   The select is the security boundary, not a performance nicety: the channel
   *   row carries encrypted credential material, and the caller spreads this
   *   result into a payload the tenant downloads. Narrowing after the query would
   *   leave the wide row one spread away from that payload.
   * @param projectId - The project's id
   * @returns The references of the project's live channels
   */
  async listChannelRefsByProject(projectId: string): Promise<ChannelRefDto[]> {
    const rows = await this.prisma.channel.findMany({
      where: { projectId, deletedAt: null },
      select: { id: true, provider: true, handle: true },
    });
    // Prisma enum values are identical string literals at runtime — safe cast.
    return rows as unknown as ChannelRefDto[];
  }

  /**
   * @method listPostExportRows
   * @description Return a project's live posts as export rows, newest first, capped at `take`.
   * @param projectId - The project's id
   * @param take - The most rows to return
   * @returns The export rows, newest first
   */
  async listPostExportRows(projectId: string, take: number): Promise<PostExportRowDto[]> {
    return this.prisma.post.findMany({
      where: { projectId, deletedAt: null },
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        publishedAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: "desc" },
      take,
    });
  }
}
