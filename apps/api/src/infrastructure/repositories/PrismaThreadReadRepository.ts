/**
 * @file PrismaThreadReadRepository.ts
 * @description Prisma adapter implementing ThreadReadRepositoryPort (read-side).
 *              Receives PrismaClient via constructor injection. Returns flat domain DTOs.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import type {
  ThreadReadRepositoryPort,
  ThreadRefDto,
} from "@core/domain/repositories/ThreadReadRepository.js";
import type {
  ThreadWithRelations,
  ThreadWithTweets,
} from "@core/domain/repositories/ReadModelDtos.js";

/**
 * Eager-include shape for thread reads that need the parent post + project.
 * Tweets are always ordered by sequenceNumber ascending.
 */
const THREAD_WITH_RELATIONS_INCLUDE = {
  post: {
    include: {
      project: true,
    },
  },
  tweets: {
    orderBy: { sequenceNumber: "asc" },
  },
} as const;

/**
 * Eager-include shape for thread reads that need only the tweets.
 */
const THREAD_WITH_TWEETS_INCLUDE = {
  tweets: {
    orderBy: { sequenceNumber: "asc" },
  },
} as const;

/**
 * PrismaThreadReadRepository
 *
 * Read-only Prisma adapter that returns flat domain DTOs. Receives PrismaClient
 * via constructor injection (DI-friendly).
 *
 * @example
 * const repo = new PrismaThreadReadRepository(prisma);
 * const thread = await repo.getById("thread-123");
 */
export class PrismaThreadReadRepository implements ThreadReadRepositoryPort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method getById
   * @description Return a single thread with its post, project, and ordered tweets, or null.
   * @param threadId - The thread's id
   * @returns The thread with its relations, or null
   */
  async getById(threadId: string): Promise<ThreadWithRelations | null> {
    const row = await this.prisma.thread.findUnique({
      where: { id: threadId },
      include: THREAD_WITH_RELATIONS_INCLUDE,
    });
    // Prisma enum values are identical string literals at runtime — safe cast.
    return row ? (row as unknown as ThreadWithRelations) : null;
  }

  /**
   * @method getByIds
   * @description Return multiple threads (with post, project, ordered tweets) in one query.
   * @param threadIds - The threads' ids
   * @returns The threads with their relations
   */
  async getByIds(threadIds: string[]): Promise<ThreadWithRelations[]> {
    const rows = await this.prisma.thread.findMany({
      where: { id: { in: threadIds } },
      include: THREAD_WITH_RELATIONS_INCLUDE,
    });
    return rows as unknown as ThreadWithRelations[];
  }

  /**
   * @method getByProjectIdAndTimeframe
   * @description Return threads created within [start, end) for a project, ordered by
   *   createdAt desc, with post, project, and ordered tweets.
   * @param projectId - The project's id
   * @param start - The start of the window, inclusive
   * @param end - The end of the window, exclusive
   * @returns The threads, newest first
   */
  async getByProjectIdAndTimeframe(
    projectId: string,
    start: Date,
    end: Date
  ): Promise<ThreadWithRelations[]> {
    const rows = await this.prisma.thread.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        post: { projectId, deletedAt: null },
      },
      include: THREAD_WITH_RELATIONS_INCLUDE,
      orderBy: { createdAt: "desc" },
    });
    return rows as unknown as ThreadWithRelations[];
  }

  /**
   * @method getByAccountIdAndTimeframe
   * @description Return threads created within [start, end) for an account (across all of
   *   its projects), ordered by createdAt desc, with post, project, and tweets.
   * @param accountId - The account's id
   * @param start - The start of the window, inclusive
   * @param end - The end of the window, exclusive
   * @returns The threads, newest first
   */
  async getByAccountIdAndTimeframe(
    accountId: string,
    start: Date,
    end: Date
  ): Promise<ThreadWithRelations[]> {
    const rows = await this.prisma.thread.findMany({
      where: {
        createdAt: { gte: start, lt: end },
        post: { deletedAt: null, project: { accountId, deletedAt: null } },
      },
      include: THREAD_WITH_RELATIONS_INCLUDE,
      orderBy: { createdAt: "desc" },
    });
    return rows as unknown as ThreadWithRelations[];
  }

  /**
   * @method getByProjectId
   * @description Return all threads for a project with their ordered tweets (no post join).
   * @param projectId - The project's id
   * @returns The project's threads with their tweets
   */
  async getByProjectId(projectId: string): Promise<ThreadWithTweets[]> {
    const rows = await this.prisma.thread.findMany({
      where: { post: { projectId, deletedAt: null } },
      include: THREAD_WITH_TWEETS_INCLUDE,
    });
    return rows as unknown as ThreadWithTweets[];
  }

  /**
   * @method getByAccountId
   * @description Return all threads for an account with their ordered tweets (no post join).
   * @param accountId - The account's id
   * @returns The account's threads with their tweets
   */
  async getByAccountId(accountId: string): Promise<ThreadWithTweets[]> {
    const rows = await this.prisma.thread.findMany({
      where: { post: { deletedAt: null, project: { accountId, deletedAt: null } } },
      include: THREAD_WITH_TWEETS_INCLUDE,
    });
    return rows as unknown as ThreadWithTweets[];
  }

  /**
   * @method listThreadRefsByProject
   * @description Return thread references under a project's live posts, capped at `take`.
   *
   *   Carries no `orderBy` on purpose: the read this serves has never ordered, and
   *   imposing one would change which rows survive the cap. See the port's
   *   unordered-take contract.
   * @param projectId - The project's id
   * @param take - The most rows to return
   * @returns The thread references
   */
  async listThreadRefsByProject(projectId: string, take: number): Promise<ThreadRefDto[]> {
    return this.prisma.thread.findMany({
      where: { post: { projectId, deletedAt: null } },
      select: { id: true, postId: true, strategy: true, createdAt: true },
      take,
    });
  }
}
