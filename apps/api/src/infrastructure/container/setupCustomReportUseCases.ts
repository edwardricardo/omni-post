/**
 * @file setupCustomReportUseCases.ts
 * @description DI registrations for Custom Report Builder feature.
 *              Registers repository adapter and all use cases/queries as singletons.
 * @layer infrastructure
 */

import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import type { PrismaClient } from "@infra/prisma";
import { PrismaCustomReportRepository } from "../repositories/PrismaCustomReportRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import { CreateCustomReportUseCase } from "@core/custom-reports/CreateCustomReportUseCase.js";
import { UpdateCustomReportUseCase } from "@core/custom-reports/UpdateCustomReportUseCase.js";
import { DeleteCustomReportUseCase } from "@core/custom-reports/DeleteCustomReportUseCase.js";
import { ListCustomReportsQuery } from "@core/custom-reports/ListCustomReportsQuery.js";
import { GetCustomReportQuery } from "@core/custom-reports/GetCustomReportQuery.js";
import { RunCustomReportQuery } from "@core/custom-reports/RunCustomReportQuery.js";
import { ScheduleCustomReportUseCase } from "@core/custom-reports/ScheduleCustomReportUseCase.js";
import { PrismaAnalyticsAggregationQuery } from "../repositories/PrismaAnalyticsAggregationQuery.js";

/**
 * @description Registers the custom report queries (list, get, run) as ready instances and the create, update,
 *   delete and schedule use cases as lazily built singletons. They share one custom report repository and one
 *   analytics aggregation query, both built on the container's Prisma client.
 * @param container - Container the registrations are added to
 */
export function setupCustomReportUseCases(container: Container): void {
  // The container's client, never the `@infra/prisma` singleton — `setup.ts` applies the tenant
  // guard and the request-scoped GUC binding there. `customReport` is guard-enrolled and
  // RLS-covered; the analytics aggregation query reads `channel` (also covered) and
  // `analyticsDailySummary`, both from authenticated tenant flows.
  const prisma = container.resolve<PrismaClient>(TOKENS.PrismaClient);
  const repo = new PrismaCustomReportRepository(prisma);
  const uow = () => container.resolve<UnitOfWork>(TOKENS.UnitOfWork);
  const analyticsAggQuery = new PrismaAnalyticsAggregationQuery(prisma);

  container.registerInstance(TOKENS.ListCustomReportsQuery, new ListCustomReportsQuery(repo));

  container.registerInstance(TOKENS.GetCustomReportQuery, new GetCustomReportQuery(repo));

  container.registerInstance(
    TOKENS.RunCustomReportQuery,
    new RunCustomReportQuery(repo, analyticsAggQuery)
  );

  container.register(
    TOKENS.CreateCustomReportUseCase,
    () => new CreateCustomReportUseCase(repo, uow()),
    true
  );

  container.register(
    TOKENS.UpdateCustomReportUseCase,
    () => new UpdateCustomReportUseCase(repo, uow()),
    true
  );

  container.register(
    TOKENS.DeleteCustomReportUseCase,
    () => new DeleteCustomReportUseCase(repo, uow()),
    true
  );

  container.register(
    TOKENS.ScheduleCustomReportUseCase,
    () => new ScheduleCustomReportUseCase(repo, uow()),
    true
  );
}
