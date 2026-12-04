/**
 * @file api.ts
 * @description Fetch helpers for the outbox dead-letter endpoints of the admin API: the paginated
 *              list, and the retry and resolve actions on one entry. Every call goes through the
 *              portal's backend proxy with the session cookie, and an entry's id is encoded where
 *              it enters a URL path, so no character of it can change the route it reaches.
 * @layer infrastructure
 */

import { jsonFetch } from "../useWebhooks/api";
import type { OutboxDeadLetterPage } from "./types";

/**
 * @description Fetches one page of the outbox events that exhausted their retries.
 * @param page - The 1-based page to fetch
 * @param limit - How many entries the page holds
 * @returns The page of entries with the total of unresolved entries
 */
export async function fetchOutboxDeadLetter(
  page: number,
  limit: number
): Promise<OutboxDeadLetterPage> {
  const json = await jsonFetch<{ ok?: boolean; data: OutboxDeadLetterPage }>(
    `/api/backend/admin/outbox/dead-letter?page=${page}&limit=${limit}`
  );
  return json.data;
}

/**
 * @description Sends an entry back to the outbox, so the relay dispatches its event again.
 * @param id - The id of the dead-letter entry
 */
export async function retryOutboxDeadLetter(id: string): Promise<void> {
  const res = await fetch(`/api/backend/admin/outbox/dead-letter/${encodeURIComponent(id)}/retry`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) throw new Error("Retry failed");
}

/**
 * @description Marks an entry resolved without dispatching its event again.
 * @param id - The id of the dead-letter entry
 */
export async function resolveOutboxDeadLetter(id: string): Promise<void> {
  const res = await fetch(
    `/api/backend/admin/outbox/dead-letter/${encodeURIComponent(id)}/resolve`,
    {
      method: "POST",
      credentials: "include",
    }
  );
  if (!res.ok) throw new Error("Resolve failed");
}
