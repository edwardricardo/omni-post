/**
 * @file queries.ts
 * @description Read-only TanStack hook for the outbox dead-letter list. Its key opens with the
 *              `["outbox"]` family, which the retry and resolve mutations invalidate, so the list
 *              refetches after either action.
 * @layer infrastructure
 */

import { useQuery } from "@tanstack/react-query";
import { fetchOutboxDeadLetter } from "./api";

/**
 * @hook useOutboxDeadLetter
 * @description Fetches one page of the outbox events that exhausted their retries.
 * @param page - Page number (default 1)
 * @param limit - Items per page (default 20)
 * @returns Query result with { data, isLoading, error }
 */
export function useOutboxDeadLetter(page = 1, limit = 20) {
  return useQuery({
    queryKey: ["outbox", "dead-letter", page, limit],
    queryFn: () => fetchOutboxDeadLetter(page, limit),
    staleTime: 30_000,
  });
}
