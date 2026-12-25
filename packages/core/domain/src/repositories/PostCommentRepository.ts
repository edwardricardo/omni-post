/**
 * @file PostCommentRepository.ts
 * @description Port interface for PostComment aggregate persistence.
 *   Defines the contract that infrastructure adapters must fulfill for
 *   comment storage, retrieval, and cursor-based pagination.
 * @layer domain
 */
import type { Result } from "@shared/types";
import type { PostCommentAggregate } from "../aggregates/PostCommentAggregate.js";
import type { EntityNotFoundError } from "../errors/index.js";

/**
 * @interface PostCommentFindOptions
 * @description Options for paginated comment queries on a specific post.
 */
export interface PostCommentFindOptions {
  cursor?: string;
  limit: number;
  parentOnly?: boolean;
}

/**
 * @interface PostCommentPaginatedResult
 * @description Paginated result for comment queries with cursor-based pagination.
 */
export interface PostCommentPaginatedResult {
  items: PostCommentAggregate[];
  nextCursor?: string;
}

/**
 * @interface PostCommentRepository
 * @description Command + query repository port for PostComment aggregate persistence.
 *   Returns domain objects, never raw Prisma types. A comment belongs to the Organization of its
 *   post, and every read names that Organization: one of another Organization does not exist for
 *   the caller.
 */
export interface PostCommentRepository {
  /**
   * @method findById
   * @description Finds a comment of an Organization by its unique identifier.
   * @param id - The comment ID string
   * @param accountId - The Organization the comment's post must belong to
   * @returns Result containing the aggregate on success, EntityNotFoundError if not found
   */
  findById(
    id: string,
    accountId: string
  ): Promise<Result<PostCommentAggregate, EntityNotFoundError>>;

  /**
   * @method findByPost
   * @description Retrieves comments for a post of an Organization with cursor-based pagination.
   *   When parentOnly is true, only top-level comments (no parentId) are returned. A cursor that
   *   names no comment of the Organization starts from the first page.
   * @param postId - The post ID to find comments for
   * @param accountId - The Organization the post must belong to
   * @param options - Pagination and filter options
   * @returns Paginated result with comments and optional next cursor
   */
  findByPost(
    postId: string,
    accountId: string,
    options: PostCommentFindOptions
  ): Promise<PostCommentPaginatedResult>;

  /**
   * @method findReplies
   * @description Retrieves all direct replies to a given comment, written in an Organization.
   * @param parentId - The parent comment ID
   * @param accountId - The Organization the replies' posts must belong to
   * @returns Array of reply comment aggregates
   */
  findReplies(parentId: string, accountId: string): Promise<PostCommentAggregate[]>;

  /**
   * @method save
   * @description Persists a comment aggregate (create or update).
   * @param comment - The PostCommentAggregate to save
   */
  save(comment: PostCommentAggregate): Promise<void>;

  /**
   * @method countByPost
   * @description Counts non-deleted comments for a given post of an Organization.
   * @param postId - The post ID
   * @param accountId - The Organization the post must belong to
   * @returns The count of active (non-deleted) comments
   */
  countByPost(postId: string, accountId: string): Promise<number>;
}
