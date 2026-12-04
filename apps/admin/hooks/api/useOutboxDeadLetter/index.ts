/**
 * @file index.ts
 * @description Barrel export for the outbox dead-letter hook module: its public import path,
 *              `@/hooks/api/useOutboxDeadLetter`, for the types, the list query and the retry and
 *              resolve mutations.
 * @layer infrastructure
 */

export type { OutboxDeadLetterEntry, OutboxDeadLetterPage } from "./types";

export { useOutboxDeadLetter } from "./queries";

export { useResolveOutboxDlq, useRetryOutboxDlq } from "./mutations";
