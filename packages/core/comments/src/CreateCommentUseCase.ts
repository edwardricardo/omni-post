/**
 * @file CreateCommentUseCase.ts
 * @description Application use case for creating a new in-context comment on a post.
 *   Validates input, creates the PostCommentAggregate, and persists it.
 * @layer application
 */

import { COMMON_ERRORS, type Result, ok, err } from "@shared/types";
import { type UseCase, UseCaseError, USE_CASE_ERRORS } from "@core/application/UseCase.js";
import type { PostCommentRepository } from "@core/domain/repositories/PostCommentRepository.js";
import type { PostRepository } from "@core/domain/repositories/PostRepository.js";
import { PostCommentAggregate } from "@core/domain/aggregates/PostCommentAggregate.js";
import { PostId } from "@core/domain/value-objects/EntityId.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";

/**
 * Input DTO for creating a comment
 */
export interface CreateCommentCommand {
  postId: string;
  /** The author's Organization; a parent comment of another one does not exist for it. */
  accountId: string;
  authorId: string;
  body: string;
  parentId?: string;
}

/**
 * Output DTO for created comment
 */
export interface CreateCommentOutput {
  id: string;
  mentions: string[];
}

/**
 * @class CreateCommentUseCase
 * @description Creates a new post comment, persists it via the repository,
 *   and returns the comment ID along with extracted mentions. The post, and the parent of a
 *   reply, are found in the author's Organization first: a comment row names no Organization,
 *   and nothing below refuses one written on another's post or thread.
 */
export class CreateCommentUseCase implements UseCase<
  CreateCommentCommand,
  CreateCommentOutput,
  UseCaseError
> {
  constructor(
    private readonly commentRepo: PostCommentRepository,
    private readonly postRepo: PostRepository,
    private readonly unitOfWork?: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Creates a new comment on a post.
   * @param command - The comment creation parameters
   * @returns Result<{ id, mentions }> on success; NOT_FOUND when the post or the parent comment
   *   does not exist in the author's Organization; another UseCaseError on failure
   */
  async execute(command: CreateCommentCommand): Promise<Result<CreateCommentOutput, UseCaseError>> {
    // Create the aggregate via the domain factory
    const createResult = PostCommentAggregate.create({
      postId: command.postId,
      authorId: command.authorId,
      body: command.body,
      ...(command.parentId !== undefined && { parentId: command.parentId }),
    });

    if (!createResult.ok) {
      return err(
        new UseCaseError(
          createResult.error.message,
          USE_CASE_ERRORS.VALIDATION_FAILED,
          createResult.error
        )
      );
    }

    const comment = createResult.value;

    const postId = PostId.fromString(command.postId);
    if (!postId.ok) {
      return err(UseCaseError.of(COMMON_ERRORS.VALIDATION_FAILED, { cause: postId.error }));
    }

    const post = await this.postRepo.findById(postId.value);
    if (!post.ok) {
      return err(UseCaseError.of(COMMON_ERRORS.NOT_FOUND, { cause: post.error }));
    }

    if (command.parentId !== undefined) {
      const parent = await this.commentRepo.findById(command.parentId, command.accountId);
      if (!parent.ok) {
        return err(UseCaseError.of(COMMON_ERRORS.NOT_FOUND, { cause: parent.error }));
      }
    }

    // Persist (atomically via UoW when available)
    const doWork = async (): Promise<Result<CreateCommentOutput, UseCaseError>> => {
      await this.commentRepo.save(comment);

      return ok({
        id: comment.id.value,
        mentions: [...comment.mentions],
      });
    };

    try {
      if (this.unitOfWork) {
        let result: Result<CreateCommentOutput, UseCaseError> = ok({
          id: comment.id.value,
          mentions: [...comment.mentions],
        });
        await this.unitOfWork.executeInTransaction(async () => {
          result = await doWork();
        });
        return result;
      }
      return await doWork();
    } catch (error: unknown) {
      return err(
        new UseCaseError(
          "Failed to save comment",
          USE_CASE_ERRORS.INTERNAL_ERROR,
          error instanceof Error ? error : undefined
        )
      );
    }
  }
}
