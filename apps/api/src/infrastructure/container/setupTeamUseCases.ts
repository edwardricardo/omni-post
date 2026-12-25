/**
 * @file setupTeamUseCases.ts
 * @description Registers the approval workflow, team member, mention notification and comment
 *              use cases in the DI container.
 * @layer infrastructure
 */
import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import { createLogger } from "../../lib/logger.js";
import type { TeamInvitationMailer } from "@core/domain/repositories/TeamInvitationMailer.js";
import type { PlatformCredentialReader } from "@core/domain/repositories/PlatformCredentialReader.js";
import type { PostRepository } from "@core/domain/index.js";
import type { ApprovalRequestRepository } from "@core/domain/repositories/ApprovalRequestRepository.js";
import type { ApprovalWorkflowRepository } from "@core/domain/repositories/ApprovalWorkflowRepository.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { CustomerRoleRepository } from "@core/domain/repositories/CustomerRoleRepository.js";
import type { PostCommentRepository } from "@core/domain/repositories/PostCommentRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import {
  SubmitForReviewUseCase,
  ApprovePostUseCase,
  RejectPostUseCase,
  GetApprovalHistoryQuery,
  GetPendingApprovalsQuery,
  CreateApprovalWorkflowUseCase,
  UpdateApprovalWorkflowUseCase,
  DeleteApprovalWorkflowUseCase,
  ListApprovalWorkflowsQuery,
} from "@core/approvals/index.js";
import {
  InviteTeamMemberUseCase,
  GetTeamMembersQuery,
  UpdateTeamMemberRoleUseCase,
  RemoveTeamMemberUseCase,
} from "@core/team/index.js";
import { NotifyMentionedUsersService } from "@core/mentions/index.js";
import type { CreateNotificationUseCase } from "@core/notifications/index.js";
import { NotificationDispatchAdapter } from "./adapters/NotificationDispatchAdapter.js";
import {
  CreateCommentUseCase,
  EditCommentUseCase,
  DeleteCommentUseCase,
  GetPostCommentsQuery,
} from "@core/comments/index.js";

/**
 * @description Registers the approval workflow, team member, mention notification and comment
 *   use cases as singletons, each built from the ports the container already holds.
 * @param container - The composition root's container, with the repositories and the services
 *   these use cases take already registered
 */
export function setupTeamUseCases(container: Container): void {
  // Register Approval Workflow Use Cases
  container.register<SubmitForReviewUseCase>(
    TOKENS.SubmitForReviewUseCase,
    () =>
      new SubmitForReviewUseCase(
        container.resolve<ApprovalRequestRepository>(TOKENS.ApprovalRequestRepository),
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork),
        container.resolve<ApprovalWorkflowRepository>(TOKENS.ApprovalWorkflowRepository)
      ),
    true
  );
  container.register<ApprovePostUseCase>(
    TOKENS.ApprovePostUseCase,
    () =>
      new ApprovePostUseCase(
        container.resolve<ApprovalRequestRepository>(TOKENS.ApprovalRequestRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<RejectPostUseCase>(
    TOKENS.RejectPostUseCase,
    () =>
      new RejectPostUseCase(
        container.resolve<ApprovalRequestRepository>(TOKENS.ApprovalRequestRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<GetApprovalHistoryQuery>(
    TOKENS.GetApprovalHistoryQuery,
    () =>
      new GetApprovalHistoryQuery(
        container.resolve<ApprovalRequestRepository>(TOKENS.ApprovalRequestRepository)
      ),
    true
  );
  container.register<GetPendingApprovalsQuery>(
    TOKENS.GetPendingApprovalsQuery,
    () =>
      new GetPendingApprovalsQuery(
        container.resolve<ApprovalRequestRepository>(TOKENS.ApprovalRequestRepository)
      ),
    true
  );

  // Register Multi-Level Approval Workflow Use Cases
  container.register<CreateApprovalWorkflowUseCase>(
    TOKENS.CreateApprovalWorkflowUseCase,
    () =>
      new CreateApprovalWorkflowUseCase(
        container.resolve<ApprovalWorkflowRepository>(TOKENS.ApprovalWorkflowRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<UpdateApprovalWorkflowUseCase>(
    TOKENS.UpdateApprovalWorkflowUseCase,
    () =>
      new UpdateApprovalWorkflowUseCase(
        container.resolve<ApprovalWorkflowRepository>(TOKENS.ApprovalWorkflowRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<DeleteApprovalWorkflowUseCase>(
    TOKENS.DeleteApprovalWorkflowUseCase,
    () =>
      new DeleteApprovalWorkflowUseCase(
        container.resolve<ApprovalWorkflowRepository>(TOKENS.ApprovalWorkflowRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<ListApprovalWorkflowsQuery>(
    TOKENS.ListApprovalWorkflowsQuery,
    () =>
      new ListApprovalWorkflowsQuery(
        container.resolve<ApprovalWorkflowRepository>(TOKENS.ApprovalWorkflowRepository)
      ),
    true
  );

  // Register Team Member Use Cases
  container.register<InviteTeamMemberUseCase>(
    TOKENS.InviteTeamMemberUseCase,
    () =>
      new InviteTeamMemberUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<CustomerRoleRepository>(TOKENS.CustomerRoleRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork),
        container.resolve<TeamInvitationMailer>(TOKENS.TeamInvitationMailer),
        container.resolve<PlatformCredentialReader>(TOKENS.PlatformCredentialService)
      ),
    true
  );
  container.register<GetTeamMembersQuery>(
    TOKENS.GetTeamMembersQuery,
    () =>
      new GetTeamMembersQuery(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository)
      ),
    true
  );
  container.register<UpdateTeamMemberRoleUseCase>(
    TOKENS.UpdateTeamMemberRoleUseCase,
    () =>
      new UpdateTeamMemberRoleUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<CustomerRoleRepository>(TOKENS.CustomerRoleRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<RemoveTeamMemberUseCase>(
    TOKENS.RemoveTeamMemberUseCase,
    () =>
      new RemoveTeamMemberUseCase(
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // @Mention notification service
  container.register<NotifyMentionedUsersService>(
    TOKENS.NotifyMentionedUsersService,
    () =>
      new NotifyMentionedUsersService(
        new NotificationDispatchAdapter(
          container.resolve<CreateNotificationUseCase>(TOKENS.CreateNotificationUseCase)
        ),
        container.resolve<CustomerUserRepository>(TOKENS.CustomerUserRepository),
        createLogger("mention-notifications")
      ),
    true
  );

  // Register Comment Use Cases
  container.register<CreateCommentUseCase>(
    TOKENS.CreateCommentUseCase,
    () =>
      new CreateCommentUseCase(
        container.resolve<PostCommentRepository>(TOKENS.PostCommentRepository),
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<EditCommentUseCase>(
    TOKENS.EditCommentUseCase,
    () =>
      new EditCommentUseCase(
        container.resolve<PostCommentRepository>(TOKENS.PostCommentRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<DeleteCommentUseCase>(
    TOKENS.DeleteCommentUseCase,
    () =>
      new DeleteCommentUseCase(
        container.resolve<PostCommentRepository>(TOKENS.PostCommentRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<GetPostCommentsQuery>(
    TOKENS.GetPostCommentsQuery,
    () =>
      new GetPostCommentsQuery(
        container.resolve<PostCommentRepository>(TOKENS.PostCommentRepository)
      ),
    true
  );
}
