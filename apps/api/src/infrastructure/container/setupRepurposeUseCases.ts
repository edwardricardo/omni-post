/**
 * @file setupRepurposeUseCases.ts
 * @description Registers AI repurpose use cases with their Prisma adapters and
 *              BullMQ dispatcher in the DI container.
 * @layer infrastructure
 */

import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import type { PrismaClient } from "@infra/prisma";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { QueuePortRegistry } from "@ports/core";
import { QUEUE_NAMES } from "@adapters/queue-bullmq";
import { ApproveRepurposeVariantUseCase } from "@core/ai/ApproveRepurposeVariantUseCase.js";
import { RejectRepurposeVariantUseCase } from "@core/ai/RejectRepurposeVariantUseCase.js";
import { DetectRepurposeCandidatesUseCase } from "@core/ai/DetectRepurposeCandidatesUseCase.js";
import { DispatchDetectRepurposeUseCase } from "@core/ai/DispatchDetectRepurposeUseCase.js";
import { ListRepurposeProposalsQuery } from "@core/ai/ListRepurposeProposalsQuery.js";
import type { ChannelQueryForIngestion } from "@core/domain/repositories/ChannelQueryForIngestion.js";
import { PrismaApproveVariantAdapter } from "../repositories/PrismaApproveVariantAdapter.js";
import { PrismaRejectVariantAdapter } from "../repositories/PrismaRejectVariantAdapter.js";
import { PrismaRepurposeDetectionAdapter } from "../repositories/PrismaRepurposeDetectionAdapter.js";
import { PrismaRepurposeProposalQueryAdapter } from "../repositories/PrismaRepurposeProposalQueryAdapter.js";
import { BullMQRepurposeJobDispatcher } from "../repositories/BullMQRepurposeJobDispatcher.js";

/**
 * @method setupRepurposeUseCases
 * @description Register all AI repurpose use cases and their port adapters.
 * @param container - Container the registrations are added to
 */
export function setupRepurposeUseCases(container: Container): void {
  // ApproveRepurposeVariantUseCase
  container.register<ApproveRepurposeVariantUseCase>(
    TOKENS.ApproveRepurposeVariantUseCase,
    () =>
      new ApproveRepurposeVariantUseCase(
        new PrismaApproveVariantAdapter(container.resolve<PrismaClient>(TOKENS.PrismaClient)),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // RejectRepurposeVariantUseCase
  container.register<RejectRepurposeVariantUseCase>(
    TOKENS.RejectRepurposeVariantUseCase,
    () =>
      new RejectRepurposeVariantUseCase(
        new PrismaRejectVariantAdapter(container.resolve<PrismaClient>(TOKENS.PrismaClient)),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // DetectRepurposeCandidatesUseCase
  container.register<DetectRepurposeCandidatesUseCase>(
    TOKENS.DetectRepurposeCandidatesUseCase,
    () =>
      new DetectRepurposeCandidatesUseCase(
        new PrismaRepurposeDetectionAdapter(container.resolve<PrismaClient>(TOKENS.PrismaClient)),
        new BullMQRepurposeJobDispatcher(
          container
            .resolve<QueuePortRegistry>(TOKENS.QueuePortRegistry)
            .forQueue(QUEUE_NAMES.GENERATE_REPURPOSE),
          QUEUE_NAMES.GENERATE_REPURPOSE
        ),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // DispatchDetectRepurposeUseCase — daily coordinator: one DETECT job per
  // account with active channels.
  container.register<DispatchDetectRepurposeUseCase>(
    TOKENS.DispatchDetectRepurposeUseCase,
    () =>
      new DispatchDetectRepurposeUseCase(
        container.resolve<ChannelQueryForIngestion>(TOKENS.ChannelQueryForIngestion),
        container
          .resolve<QueuePortRegistry>(TOKENS.QueuePortRegistry)
          .forQueue(QUEUE_NAMES.DETECT_REPURPOSE),
        QUEUE_NAMES.DETECT_REPURPOSE,
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );

  // ListRepurposeProposalsQuery — read-side: account-scoped proposals page.
  container.register<ListRepurposeProposalsQuery>(
    TOKENS.ListRepurposeProposalsQuery,
    () =>
      new ListRepurposeProposalsQuery(
        new PrismaRepurposeProposalQueryAdapter(
          container.resolve<PrismaClient>(TOKENS.PrismaClient)
        )
      ),
    true
  );
}
