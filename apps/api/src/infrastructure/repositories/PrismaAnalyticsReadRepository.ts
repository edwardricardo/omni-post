/**
 * @file PrismaAnalyticsReadRepository.ts
 * @description Prisma adapter implementing AnalyticsReadRepositoryPort. Serves analytics
 *              consumers with flat domain DTOs. Receives PrismaClient via constructor injection.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import type {
  AnalyticsReadRepositoryPort,
  AnalyticsQueryOptions,
  AnalyticsWithRelations,
  EngagementMetrics,
  DailySummaryDto,
  MonthlySummaryDto,
  ProjectEntriesOptions,
} from "@core/domain/repositories/AnalyticsReadRepository.js";
import type { AnalyticsDto } from "@core/domain/repositories/ReadModelDtos.js";

/**
 * PrismaAnalyticsReadRepository
 *
 * Read-only Prisma adapter that returns flat domain DTOs.
 * Receives PrismaClient via constructor injection (DI-friendly).
 *
 * The aggregateEngagement method is a pure sync computation bundled here for
 * backwards compatibility — callers previously relied on it via the same
 * repository instance.
 *
 * @example
 * const repo = new PrismaAnalyticsReadRepository(prisma);
 * const analytics = await repo.getByPostIds(["post-1", "post-2"]);
 */
export class PrismaAnalyticsReadRepository implements AnalyticsReadRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method getByPostIds
   * @description Reads the analytics entries of a set of posts, each with its post and
   *   channel joined, in one `IN` query rather than one query per post.
   * @param postIds - The posts whose entries are read
   * @param options - Capture range, provider, paging and ordering; newest capture first by
   *   default
   * @returns The entries with their post and channel
   */
  async getByPostIds(
    postIds: string[],
    options: AnalyticsQueryOptions = {}
  ): Promise<AnalyticsWithRelations[]> {
    const rows = await this.prisma.analytics.findMany({
      where: {
        postId: { in: postIds },
        ...((options.startDate || options.endDate) && {
          capturedAt: {
            ...(options.startDate && { gte: options.startDate }),
            ...(options.endDate && { lte: options.endDate }),
          },
        }),
        ...(options.provider && { provider: options.provider as never }),
      },
      include: {
        post: true,
        channel: true,
      },
      ...(options.take !== undefined && { take: options.take }),
      ...(options.skip !== undefined && { skip: options.skip }),
      orderBy: options.orderBy ?? { capturedAt: "desc" },
    });
    // Prisma Provider enum values are identical string literals at runtime — safe cast.
    return rows as unknown as AnalyticsWithRelations[];
  }

  /**
   * @method getByProjectId
   * @description Reads the analytics entries of every live post of a project. It runs two
   *   queries (the project's post ids, then their entries) to avoid a nested relation that
   *   would add a join on the project side.
   * @param projectId - The project whose entries are read
   * @param options - Capture range, provider, paging and ordering; newest capture first by
   *   default
   * @returns The project's entries
   */
  async getByProjectId(
    projectId: string,
    options: AnalyticsQueryOptions = {}
  ): Promise<AnalyticsDto[]> {
    const posts = await this.prisma.post.findMany({
      where: { projectId, deletedAt: null },
      select: { id: true },
    });
    const postIds = posts.map((p) => p.id);

    const rows = await this.prisma.analytics.findMany({
      where: {
        postId: { in: postIds },
        ...((options.startDate || options.endDate) && {
          capturedAt: {
            ...(options.startDate && { gte: options.startDate }),
            ...(options.endDate && { lte: options.endDate }),
          },
        }),
        ...(options.provider && { provider: options.provider as never }),
      },
      ...(options.take !== undefined && { take: options.take }),
      ...(options.skip !== undefined && { skip: options.skip }),
      orderBy: options.orderBy ?? { capturedAt: "desc" },
    });
    return rows as unknown as AnalyticsDto[];
  }

  /**
   * @method listProjectEntries
   * @description Reads a project's analytics entries in one bounded nested-join read,
   *   newest capture first. The explicit select names the nine columns the analytics table
   *   holds today, which are also exactly the nine the export emits. It is a no-op against
   *   the current schema and that is the point: without it, adding a tenth column would
   *   silently add a key to a tenant-facing payload, and no test could catch it — the mock
   *   the route characterization runs against does not project selects either, so only
   *   naming the columns here states the intent.
   * @param projectId - The project whose entries are read
   * @param options - The lower bound on capture time, if any, and the required row bound
   * @returns At most `options.take` entries
   */
  async listProjectEntries(
    projectId: string,
    options: ProjectEntriesOptions
  ): Promise<AnalyticsDto[]> {
    const rows = await this.prisma.analytics.findMany({
      where: {
        post: { projectId, deletedAt: null },
        // Conditional spread, not `capturedAt: undefined`: under
        // exactOptionalPropertyTypes the explicit undefined is a different value.
        ...(options.since !== undefined && { capturedAt: { gte: options.since } }),
      },
      select: {
        id: true,
        postId: true,
        channelId: true,
        provider: true,
        views: true,
        likes: true,
        comments: true,
        shares: true,
        capturedAt: true,
      },
      orderBy: { capturedAt: "desc" },
      take: options.take,
    });
    // Prisma enum values are identical string literals at runtime — safe cast.
    return rows as unknown as AnalyticsDto[];
  }

  /**
   * @method getLatestForPosts
   * @description Reads the most recent analytics entry of each post in the set: it reads
   *   every entry newest first and keeps the first one of each post.
   * @param postIds - The posts whose latest entry is read
   * @returns One entry for each post that has any
   */
  async getLatestForPosts(postIds: string[]): Promise<AnalyticsDto[]> {
    const analytics = await this.prisma.analytics.findMany({
      where: { postId: { in: postIds } },
      orderBy: { capturedAt: "desc" },
    });

    const latestMap = new Map<string, AnalyticsDto>();
    for (const record of analytics) {
      if (record.postId && !latestMap.has(record.postId)) {
        latestMap.set(record.postId, record as unknown as AnalyticsDto);
      }
    }

    return Array.from(latestMap.values());
  }

  /**
   * @method aggregateEngagement
   * @description Sums views, likes, comments and shares over a set of entries, with the
   *   engagement total (likes, comments and shares) and its rate per view as a percentage.
   *   It reads no database.
   * @param analytics - The entries to sum; a missing count reads as zero
   * @returns The totals, with a rate of 0 when there are no views
   */
  aggregateEngagement(analytics: AnalyticsDto[]): EngagementMetrics {
    const totalViews = analytics.reduce((sum, a) => sum + (a.views ?? 0), 0);
    const totalLikes = analytics.reduce((sum, a) => sum + (a.likes ?? 0), 0);
    const totalComments = analytics.reduce((sum, a) => sum + (a.comments ?? 0), 0);
    const totalShares = analytics.reduce((sum, a) => sum + (a.shares ?? 0), 0);

    const totalEngagement = totalLikes + totalComments + totalShares;
    const avgEngagementRate = totalViews > 0 ? (totalEngagement / totalViews) * 100 : 0;

    return {
      totalViews,
      totalLikes,
      totalComments,
      totalShares,
      totalEngagement,
      avgEngagementRate,
    };
  }

  /**
   * @method getDailySummary
   * @description Reads a channel's daily summaries from the pre-aggregated
   *   `AnalyticsDailySummary` table, oldest day first.
   * @param channelId - The channel whose summaries are read
   * @param startDate - The first day, inclusive
   * @param endDate - The last day, inclusive
   * @returns The daily summaries in the range
   */
  async getDailySummary(
    channelId: string,
    startDate: Date,
    endDate: Date
  ): Promise<DailySummaryDto[]> {
    const rows = await this.prisma.analyticsDailySummary.findMany({
      where: {
        channelId,
        date: { gte: startDate, lte: endDate },
      },
      orderBy: { date: "asc" },
    });
    return rows as unknown as DailySummaryDto[];
  }

  /**
   * @method getMonthlySummary
   * @description Reads a channel's monthly summaries from the pre-aggregated
   *   `AnalyticsMonthlySummary` table, oldest month first.
   * @param channelId - The channel whose summaries are read
   * @param startDate - The first month, inclusive
   * @param endDate - The last month, inclusive
   * @returns The monthly summaries in the range
   */
  async getMonthlySummary(
    channelId: string,
    startDate: Date,
    endDate: Date
  ): Promise<MonthlySummaryDto[]> {
    const rows = await this.prisma.analyticsMonthlySummary.findMany({
      where: {
        channelId,
        month: { gte: startDate, lte: endDate },
      },
      orderBy: { month: "asc" },
    });
    return rows as unknown as MonthlySummaryDto[];
  }
}
