/**
 * @file PrismaApprovalRequestRepository.ts
 * @description Infrastructure adapter implementing ApprovalRequestRepository port
 *   using Prisma ORM. Maps between Prisma database types and domain aggregates.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import { type Result, ok, err } from "@shared/types";
import { withTenantTransaction } from "../unitofwork/tenantTransaction.js";
import type { ApprovalRequestRepository } from "@core/domain/repositories/ApprovalRequestRepository.js";
import {
  ApprovalRequestAggregate,
  type Review,
} from "@core/domain/aggregates/ApprovalRequestAggregate.js";
import { ApprovalRequestId } from "@core/domain/value-objects/ApprovalRequestId.js";
import { ApprovalStatus } from "@core/domain/value-objects/ApprovalStatus.js";
import { ReviewDecision } from "@core/domain/value-objects/ReviewDecision.js";
import { EntityNotFoundError, type DomainError } from "@core/domain/errors/index.js";

/**
 * Raw Prisma row shape for type-safe mapping (ApprovalRequest with reviews)
 */
interface PrismaApprovalRequestRow {
  id: string;
  postId: string;
  /** Nullable since `ApprovalRequest.submitterId` became `ON DELETE SET NULL`. */
  submitterId: string | null;
  workflowId: string | null;
  currentLevel: number;
  totalLevels: number;
  status: string;
  comment: string | null;
  createdAt: Date;
  updatedAt: Date;
  reviews: PrismaApprovalReviewRow[];
}

/**
 * Raw Prisma row shape for a single review
 */
interface PrismaApprovalReviewRow {
  id: string;
  requestId: string;
  /** Nullable since `ApprovalReview.reviewerId` became `ON DELETE SET NULL`. */
  reviewerId: string | null;
  decision: string;
  comment: string | null;
  level: number;
  reviewedAt: Date;
}

/**
 * @class PrismaApprovalRequestRepository
 * @description Adapter for ApprovalRequestRepository using Prisma.
 *   Converts between Prisma database records and ApprovalRequestAggregate domain objects.
 *   The table has no account column and the tenant guard does not cover it, so every read holds
 *   the Organization through the post's.
 */
export class PrismaApprovalRequestRepository implements ApprovalRequestRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method findById
   * @description Finds an approval request of an Organization by its unique identifier, including
   *   reviews.
   * @param id - The approval request ID string
   * @param accountId - The Organization the request's post must belong to
   * @returns Result containing the aggregate on success, EntityNotFoundError if missing
   */
  async findById(
    id: string,
    accountId: string
  ): Promise<Result<ApprovalRequestAggregate, EntityNotFoundError>> {
    try {
      const row = await this.prisma.approvalRequest.findUnique({
        where: { id, post: { accountId } },
        include: { reviews: true },
      });

      if (!row) {
        return err(new EntityNotFoundError("ApprovalRequest", id));
      }

      return ok(this.toDomain(row));
    } catch (error: unknown) {
      return err(
        new EntityNotFoundError(
          "ApprovalRequest",
          `${id} (query failed: ${error instanceof Error ? error.message : String(error)})`
        )
      );
    }
  }

  /**
   * @method findByPostId
   * @description Retrieves all approval requests for a given post of an Organization, including
   *   reviews.
   * @param postId - The post ID to search by
   * @param accountId - The Organization the post must belong to
   * @returns Array of matching ApprovalRequestAggregate instances
   */
  async findByPostId(postId: string, accountId: string): Promise<ApprovalRequestAggregate[]> {
    const rows = await this.prisma.approvalRequest.findMany({
      where: { postId, post: { accountId } },
      include: { reviews: true },
      orderBy: { createdAt: "desc" },
    });

    return rows.map((row) => this.toDomain(row));
  }

  /**
   * @method findPendingForReviewer
   * @description Retrieves all pending approval requests of an Organization where the given
   *   member has not yet submitted a review and is not the submitter.
   * @param reviewerId - The reviewer's member ID
   * @param accountId - The Organization whose requests are read
   * @returns Array of pending ApprovalRequestAggregate instances
   */
  async findPendingForReviewer(
    reviewerId: string,
    accountId: string
  ): Promise<ApprovalRequestAggregate[]> {
    const rows = await this.prisma.approvalRequest.findMany({
      where: {
        post: { accountId },
        status: "PENDING",
        submitterId: { not: reviewerId },
        reviews: {
          none: {
            reviewerId,
          },
        },
      },
      include: { reviews: true },
      orderBy: { createdAt: "asc" },
    });

    return rows.map((row) => this.toDomain(row));
  }

  /**
   * @method save
   * @description Persists an approval request aggregate (create or update via upsert).
   *   Also upserts all reviews within the aggregate.
   * @param request - The ApprovalRequestAggregate to save
   * @returns Result<void> on success, DomainError on failure
   */
  async save(request: ApprovalRequestAggregate): Promise<Result<void, DomainError>> {
    try {
      const json = request.toJSON();
      const reviews = request.reviews;

      // Cast domain status/decision strings to the Prisma enum types.
      // The domain layer validates these values, so the cast is safe.
      // Use Awaited<ReturnType> to extract the concrete enum type from a findFirst result.
      type PrismaApprovalRow = NonNullable<
        Awaited<ReturnType<typeof this.prisma.approvalRequest.findFirst>>
      >;
      type PrismaReviewRow = NonNullable<
        Awaited<ReturnType<typeof this.prisma.approvalReview.findFirst>>
      >;

      const statusValue = json.status as PrismaApprovalRow["status"];

      // Joins the caller's unit of work when one is open: `SubmitForReviewUseCase` and the
      // approve/reject use cases save the request as one step of a larger transaction, and a
      // request that commits on its own outlives the rollback of the decision that produced it.
      await withTenantTransaction(this.prisma, async (tx) => {
        // Upsert the approval request
        await tx.approvalRequest.upsert({
          where: { id: request.id.value },
          create: {
            id: request.id.value,
            postId: request.postId,
            submitterId: request.submitterId,
            status: statusValue,
            comment: (json.comment as string) ?? null,
            ...(request.workflowId !== undefined && { workflowId: request.workflowId }),
            currentLevel: request.currentLevel,
            totalLevels: request.totalLevels,
          },
          update: {
            status: statusValue,
            currentLevel: request.currentLevel,
          },
        });

        // Upsert each review
        for (const review of reviews) {
          const decisionValue = review.decision.value as PrismaReviewRow["decision"];
          await tx.approvalReview.upsert({
            where: { id: review.id },
            create: {
              id: review.id,
              requestId: request.id.value,
              reviewerId: review.reviewerId,
              decision: decisionValue,
              comment: review.comment ?? null,
              level: review.level,
              reviewedAt: review.reviewedAt,
            },
            update: {
              decision: decisionValue,
              comment: review.comment ?? null,
            },
          });
        }
      });

      return ok(undefined);
    } catch (error: unknown) {
      return err(
        new EntityNotFoundError(
          "ApprovalRequest",
          `save failed: ${error instanceof Error ? error.message : String(error)}`
        )
      );
    }
  }

  /**
   * @method toDomain
   * @description Maps a Prisma row (with reviews) to an ApprovalRequestAggregate domain object.
   * @param row - Raw Prisma record including reviews
   * @returns Reconstituted ApprovalRequestAggregate
   */
  private toDomain(row: PrismaApprovalRequestRow): ApprovalRequestAggregate {
    // Map status from DB string to domain value object
    const statusResult = ApprovalStatus.create(row.status);
    const status = statusResult.ok ? statusResult.value : ApprovalStatus.pending();

    // Map reviews from DB rows to domain Review objects
    const reviews: Review[] = row.reviews.map((r) => {
      const decisionResult = ReviewDecision.create(r.decision);
      const decision = decisionResult.ok ? decisionResult.value : ReviewDecision.approved();

      return {
        id: r.id,
        reviewerId: r.reviewerId,
        decision,
        ...(r.comment !== null && { comment: r.comment }),
        level: r.level,
        reviewedAt: r.reviewedAt,
      };
    });

    return ApprovalRequestAggregate.reconstitute({
      id: ApprovalRequestId.fromStringUnsafe(row.id),
      postId: row.postId,
      submitterId: row.submitterId,
      status,
      ...(row.comment !== null && { comment: row.comment }),
      ...(row.workflowId !== null && { workflowId: row.workflowId }),
      currentLevel: row.currentLevel,
      totalLevels: row.totalLevels,
      reviews,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      version: 0,
    });
  }
}
