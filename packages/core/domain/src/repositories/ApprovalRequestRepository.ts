/**
 * @file ApprovalRequestRepository.ts
 * @description Port interface for ApprovalRequest aggregate persistence.
 *   Defines the contract that infrastructure adapters must fulfill
 *   for the content approval workflow.
 * @layer domain
 */
import type { Result } from "@shared/types";
import type { ApprovalRequestAggregate } from "../aggregates/ApprovalRequestAggregate.js";
import type { DomainError, EntityNotFoundError } from "../errors/index.js";

/**
 * @interface ApprovalRequestRepository
 * @description Command + query repository port for ApprovalRequest aggregate persistence.
 *   Returns domain objects, never raw Prisma types. A request belongs to the Organization of its
 *   post, and every read names that Organization: one of another Organization does not exist for
 *   the caller.
 */
export interface ApprovalRequestRepository {
  /**
   * @method findById
   * @description Finds an approval request of an Organization by its unique identifier.
   * @param id - The approval request ID string
   * @param accountId - The Organization the request's post must belong to
   * @returns Result containing the aggregate on success, EntityNotFoundError if not found
   */
  findById(
    id: string,
    accountId: string
  ): Promise<Result<ApprovalRequestAggregate, EntityNotFoundError>>;

  /**
   * @method findByPostId
   * @description Retrieves all approval requests for a given post of an Organization.
   * @param postId - The post ID to search by
   * @param accountId - The Organization the post must belong to
   * @returns Array of matching ApprovalRequestAggregate instances
   */
  findByPostId(postId: string, accountId: string): Promise<ApprovalRequestAggregate[]>;

  /**
   * @method findPendingForReviewer
   * @description Retrieves all pending approval requests of an Organization where the given
   *   member is eligible to review (i.e., has not yet submitted a review).
   * @param reviewerId - The reviewer's member ID
   * @param accountId - The Organization whose requests are read
   * @returns Array of pending ApprovalRequestAggregate instances
   */
  findPendingForReviewer(
    reviewerId: string,
    accountId: string
  ): Promise<ApprovalRequestAggregate[]>;

  /**
   * @method save
   * @description Persists an approval request aggregate (create or update).
   * @param request - The ApprovalRequestAggregate to save
   * @returns Result<void> on success, DomainError on failure
   */
  save(request: ApprovalRequestAggregate): Promise<Result<void, DomainError>>;
}
