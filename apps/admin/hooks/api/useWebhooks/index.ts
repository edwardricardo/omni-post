/**
 * @file index.ts
 * @description Barrel export for the webhooks hook module: its public import
 *              path, `@/hooks/api/useWebhooks`, for the types, queries and
 *              mutations split across types/api/queries/mutations.
 * @layer infrastructure
 */

export type { DeadLetterEvent, WebhookEvent, WebhookSubscription } from "./types";

export {
  useDlqMetrics,
  useProjectsForSubscriptionForm,
  useWebhookDeadLetterEvents,
  useWebhookEventDetail,
  useWebhookEvents,
  useWebhookMetrics,
  useWebhookSubscriptions,
} from "./queries";

export {
  useCreateWebhookSubscription,
  useDeleteWebhookSubscription,
  useExportWebhookEvents,
  useRetryAllWebhookDeadLetter,
  useRetryWebhookDeadLetter,
  useUpdateWebhookSubscription,
} from "./mutations";
