/**
 * @file setupPostUseCases.ts
 * @description Registers all post-related use cases in the DI container.
 *              Extracted from setupUseCases.ts for domain-based modularization.
 * @layer infrastructure
 */
import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import type {
  PostRepository,
  PostQueryRepository,
  EventDispatcher,
  ChannelRepository,
} from "@core/domain/index.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { BusinessMetricsPort } from "@core/domain/repositories/BusinessMetricsPort.js";
import type { QueuePortRegistry } from "@ports/core";
import { QUEUE_NAMES } from "@adapters/queue-bullmq";
import type { BulkScheduleBatchRepository } from "@core/domain/repositories/BulkScheduleBatchRepository.js";
import type { BulkScheduleQueryRepository } from "@core/domain/repositories/BulkScheduleQueryRepository.js";
import type { OutboxWriter } from "@core/domain/repositories/OutboxWriter.js";
import {
  CreatePostUseCase,
  UpdatePostUseCase,
  ListPostsUseCase,
  DeletePostUseCase,
  SchedulePostUseCase,
  GetPostWithThreadQuery,
  ListPostsGlobalQuery,
  ArchivePostsBatchUseCase,
  HardDeletePostsBatchUseCase,
  DuplicatePostsBatchUseCase,
  CompletePostPublishingUseCase,
} from "@core/posts/index.js";
import { ParseBulkScheduleCsvUseCase } from "@core/bulk-scheduling/ParseBulkScheduleCsvUseCase.js";
import { ConfirmBulkScheduleUseCase } from "@core/bulk-scheduling/ConfirmBulkScheduleUseCase.js";
import { PostCreationAdapter } from "./adapters/PostCreationAdapter.js";
import { ProcessBulkScheduleRowUseCase } from "@core/bulk-scheduling/ProcessBulkScheduleRowUseCase.js";
import { FailBulkScheduleRowUseCase } from "@core/bulk-scheduling/FailBulkScheduleRowUseCase.js";
import { GetBulkScheduleBatchQuery } from "@core/bulk-scheduling/GetBulkScheduleBatchQuery.js";
import { BulkScheduleDispatchEventHandler } from "../../bulk-scheduling/BulkScheduleDispatchEventHandler.js";
import { BulkScheduleReconciliationService } from "../../bulk-scheduling/BulkScheduleReconciliationService.js";
import type { PrismaClient } from "@infra/prisma";
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";

/**
 * @description Registers, as lazily built singletons, the post use cases and queries (create, update, list, delete,
 *   schedule, archive, hard delete and duplicate in batch, complete publishing, thread and global listings) and the
 *   bulk scheduling use cases, dispatch event handler and reconciliation service. The dependencies each one needs
 *   are resolved from the same container when it is first requested.
 * @param container - Container the registrations are added to
 */
export function setupPostUseCases(container: Container): void {
  // Register Post Use Cases
  container.register<CreatePostUseCase>(
    TOKENS.CreatePostUseCase,
    () =>
      new CreatePostUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<EventDispatcher>(TOKENS.EventDispatcher),
        container.resolve<BusinessMetricsPort>(TOKENS.BusinessMetricsPort),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<UpdatePostUseCase>(
    TOKENS.UpdatePostUseCase,
    () =>
      new UpdatePostUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<EventDispatcher>(TOKENS.EventDispatcher),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<ListPostsUseCase>(
    TOKENS.ListPostsUseCase,
    () => new ListPostsUseCase(container.resolve<PostQueryRepository>(TOKENS.PostQueryRepository)),
    true
  );
  container.register<DeletePostUseCase>(
    TOKENS.DeletePostUseCase,
    () =>
      new DeletePostUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<BusinessMetricsPort>(TOKENS.BusinessMetricsPort),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<ArchivePostsBatchUseCase>(
    TOKENS.ArchivePostsBatchUseCase,
    () =>
      new ArchivePostsBatchUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<HardDeletePostsBatchUseCase>(
    TOKENS.HardDeletePostsBatchUseCase,
    () =>
      new HardDeletePostsBatchUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<DuplicatePostsBatchUseCase>(
    TOKENS.DuplicatePostsBatchUseCase,
    () =>
      new DuplicatePostsBatchUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<EventDispatcher>(TOKENS.EventDispatcher),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // Promotion writer. Takes NO EventDispatcher on purpose: its events must be
  // delivered once, AFTER the commit, by the outbox relay — dispatching inside
  // the transaction would tell subscribers a post was published while the
  // transaction could still roll back.
  container.register<CompletePostPublishingUseCase>(
    TOKENS.CompletePostPublishingUseCase,
    () =>
      new CompletePostPublishingUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<ChannelRepository>(TOKENS.ChannelRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // Register Post Scheduling Use Cases
  container.register<SchedulePostUseCase>(
    TOKENS.SchedulePostUseCase,
    () =>
      new SchedulePostUseCase(
        container.resolve<PostRepository>(TOKENS.PostRepository),
        container.resolve<EventDispatcher>(TOKENS.EventDispatcher),
        container.resolve<ChannelRepository>(TOKENS.ChannelRepository),
        container.resolve<BusinessMetricsPort>(TOKENS.BusinessMetricsPort),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<GetPostWithThreadQuery>(
    TOKENS.GetPostWithThreadQuery,
    () =>
      new GetPostWithThreadQuery(
        container.resolve<PostQueryRepository>(TOKENS.PostQueryRepository)
      ),
    true
  );
  container.register<ListPostsGlobalQuery>(
    TOKENS.ListPostsGlobalQuery,
    () =>
      new ListPostsGlobalQuery(container.resolve<PostQueryRepository>(TOKENS.PostQueryRepository)),
    true
  );

  // Register Bulk CSV Scheduling Use Cases
  container.register<ProcessBulkScheduleRowUseCase>(
    TOKENS.ProcessBulkScheduleRowUseCase,
    () =>
      new ProcessBulkScheduleRowUseCase(
        container.resolve<BulkScheduleBatchRepository>(TOKENS.BulkScheduleBatchRepository),
        new PostCreationAdapter(
          container.resolve<CreatePostUseCase>(TOKENS.CreatePostUseCase),
          container.resolve<SchedulePostUseCase>(TOKENS.SchedulePostUseCase)
        ),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<FailBulkScheduleRowUseCase>(
    TOKENS.FailBulkScheduleRowUseCase,
    () =>
      new FailBulkScheduleRowUseCase(
        container.resolve<BulkScheduleBatchRepository>(TOKENS.BulkScheduleBatchRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<GetBulkScheduleBatchQuery>(
    TOKENS.GetBulkScheduleBatchQuery,
    () =>
      new GetBulkScheduleBatchQuery(
        container.resolve<BulkScheduleQueryRepository>(TOKENS.BulkScheduleQueryRepository)
      ),
    true
  );

  // 2-phase bulk scheduling use cases.
  // ParseBulkScheduleCsvUseCase: stateless CSV parse — no deps needed.
  container.register<ParseBulkScheduleCsvUseCase>(
    TOKENS.ParseBulkScheduleCsvUseCase,
    () => new ParseBulkScheduleCsvUseCase(),
    true
  );

  // ConfirmBulkScheduleUseCase: atomic TX — requires batchRepo, channelRepo,
  // OutboxWriter (self-resolves tx client via PrismaUnitOfWork), and UnitOfWork.
  container.register<ConfirmBulkScheduleUseCase>(
    TOKENS.ConfirmBulkScheduleUseCase,
    () =>
      new ConfirmBulkScheduleUseCase(
        container.resolve<BulkScheduleBatchRepository>(TOKENS.BulkScheduleBatchRepository),
        container.resolve<ChannelRepository>(TOKENS.ChannelRepository),
        container.resolve<OutboxWriter>(TOKENS.OutboxWriter),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // Durability core — dispatch handler + reconciliation backstop

  // BulkScheduleDispatchEventHandler: subscribes to BulkScheduleRowConfirmed outbox
  // events and enqueues one BULK_SCHEDULE BullMQ job per row. Deduped by
  // dedupeKey = bulk-{batchId}-{itemId}. Mirrors TriageDispatchEventHandler.
  container.register<BulkScheduleDispatchEventHandler>(
    TOKENS.BulkScheduleDispatchEventHandler,
    () => {
      const queue = container
        .resolve<QueuePortRegistry>(TOKENS.QueuePortRegistry)
        .forQueue(QUEUE_NAMES.BULK_SCHEDULE);
      return new BulkScheduleDispatchEventHandler(queue);
    },
    true
  );

  // BulkScheduleReconciliationService: 60-second sweep that re-enqueues jobs for
  // rows whose outbox events were archived to the DLQ (stuck PENDING items).
  container.register<BulkScheduleReconciliationService>(
    TOKENS.BulkScheduleReconciliationService,
    () => {
      const queue = container
        .resolve<QueuePortRegistry>(TOKENS.QueuePortRegistry)
        .forQueue(QUEUE_NAMES.BULK_SCHEDULE);
      return new BulkScheduleReconciliationService(
        container.resolve<PrismaClient>(TOKENS.PrismaClient),
        container.resolve<BackgroundTaskScheduler>(TOKENS.BackgroundTaskScheduler),
        queue
      );
    },
    true
  );
}
