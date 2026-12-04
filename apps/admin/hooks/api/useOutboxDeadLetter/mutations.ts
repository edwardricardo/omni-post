/**
 * @file mutations.ts
 * @description Mutation hooks for the outbox dead-letter entries: retry and resolve. Each one
 *              invalidates the `["outbox"]` key family on success, so the list refetches.
 *
 *              Errors propagate to the global `MutationCache.onError` handler wired in
 *              `createAppQueryClient`.
 * @layer infrastructure
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { resolveOutboxDeadLetter, retryOutboxDeadLetter } from "./api";

const OUTBOX_KEY = ["outbox"] as const;

/**
 * @hook useRetryOutboxDlq
 * @description Mutation that retries an outbox dead-letter entry by ID.
 * @returns Mutation object with mutate(id) and status fields
 */
export function useRetryOutboxDlq() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: retryOutboxDeadLetter,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: OUTBOX_KEY });
    },
  });
}

/**
 * @hook useResolveOutboxDlq
 * @description Mutation that resolves an outbox dead-letter entry by ID.
 * @returns Mutation object with mutate(id) and status fields
 */
export function useResolveOutboxDlq() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: resolveOutboxDeadLetter,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: OUTBOX_KEY });
    },
  });
}
