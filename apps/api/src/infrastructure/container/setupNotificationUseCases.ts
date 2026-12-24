/**
 * @file setupNotificationUseCases.ts
 * @description Registers the notification use cases in the DI container.
 * @layer infrastructure
 */
import type { Container } from "./Container.js";
import { TOKENS } from "./types.js";
import type {
  NotificationRepository,
  NotificationPreferenceRepository,
} from "@core/domain/repositories/NotificationRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import {
  CreateNotificationUseCase,
  GetNotificationsQuery,
  MarkNotificationReadUseCase,
  MarkAllNotificationsReadUseCase,
  GetUnreadCountQuery,
} from "@core/notifications/index.js";

/**
 * @description Registers the notification use cases and queries as singletons.
 * @param container - The DI container that receives the registrations.
 */
export function setupNotificationUseCases(container: Container): void {
  // Register Notification Use Cases
  container.register<CreateNotificationUseCase>(
    TOKENS.CreateNotificationUseCase,
    () =>
      new CreateNotificationUseCase(
        container.resolve<NotificationRepository>(TOKENS.NotificationRepository),
        container.resolve<NotificationPreferenceRepository>(
          TOKENS.NotificationPreferenceRepository
        ),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<GetNotificationsQuery>(
    TOKENS.GetNotificationsQuery,
    () =>
      new GetNotificationsQuery(
        container.resolve<NotificationRepository>(TOKENS.NotificationRepository)
      ),
    true
  );
  container.register<MarkNotificationReadUseCase>(
    TOKENS.MarkNotificationReadUseCase,
    () =>
      new MarkNotificationReadUseCase(
        container.resolve<NotificationRepository>(TOKENS.NotificationRepository),
        container.resolve<UnitOfWork>(TOKENS.UnitOfWork)
      ),
    true
  );
  container.register<MarkAllNotificationsReadUseCase>(
    TOKENS.MarkAllNotificationsReadUseCase,
    () =>
      new MarkAllNotificationsReadUseCase(
        container.resolve<NotificationRepository>(TOKENS.NotificationRepository)
      ),
    true
  );
  container.register<GetUnreadCountQuery>(
    TOKENS.GetUnreadCountQuery,
    () =>
      new GetUnreadCountQuery(
        container.resolve<NotificationRepository>(TOKENS.NotificationRepository)
      ),
    true
  );
}
