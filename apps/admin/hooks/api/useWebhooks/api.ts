/**
 * @file api.ts
 * @description Internal fetch helpers for the webhooks endpoints — dashboard
 *              metrics, subscriptions CRUD, events listing/detail/export, and
 *              webhook DLQ retry — and the JSON fetch helper they read with.
 *              Errors flow through `ApiError.fromResponse` so the global
 *              MutationCache.onError handler captures them with structured
 *              context.
 * @layer infrastructure
 */

import { ApiError } from "@packages/api-errors";
import type {
  CreateWebhookSubscriptionInput,
  DashboardMetrics,
  DeadLetterFilters,
  DeadLetterPage,
  DlqMetrics,
  UpdateWebhookSubscriptionInput,
  WebhookEvent,
  WebhookEventsFilters,
  WebhookEventsPage,
  WebhookSubscription,
} from "./types";

/**
 * @description Requests a JSON endpoint through the portal's backend proxy with the session
 *              cookie, and parses the body.
 * @param url - The proxied URL, beginning with `/api/backend`
 * @param init - Standard fetch options, spread over the credentials default
 * @returns The parsed body, typed as the caller declares
 */
export async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  return res.json() as Promise<T>;
}

// ---------------------------------------------------------------------------
// Dashboard metrics
// ---------------------------------------------------------------------------

/**
 * @description Fetches the webhook dashboard metrics for a time window.
 * @param timeRange - Time window for the metrics (e.g. "1h", "24h", "7d")
 * @param selectedProvider - Provider filter; "all" or absent means every provider
 * @returns The dashboard metrics
 */
export async function fetchWebhookMetrics(
  timeRange: string,
  selectedProvider?: string
): Promise<DashboardMetrics> {
  const params = new URLSearchParams({
    timeRange,
    ...(selectedProvider && selectedProvider !== "all" && { provider: selectedProvider }),
  });
  const json = await jsonFetch<{ ok: boolean; data: DashboardMetrics }>(
    `/api/backend/webhooks/dashboard/metrics?${params}`
  );
  if (!json.ok || !json.data) throw new Error("Failed to fetch webhook metrics data");
  return json.data;
}

/**
 * @description Fetches the dead-letter lifecycle counters of the webhook dashboard.
 * @returns The unresolved, archived and outbox dead-letter totals
 */
export async function fetchDlqMetrics(): Promise<DlqMetrics> {
  const json = await jsonFetch<{ ok: boolean; data: DlqMetrics }>(
    "/api/backend/webhooks/dashboard/dead-letter/metrics"
  );
  return json.data;
}

// ---------------------------------------------------------------------------
// Subscriptions
// ---------------------------------------------------------------------------

/**
 * @description Fetches the webhook subscriptions, whichever envelope the response carries them in.
 * @returns The subscriptions, or an empty list for a shape it does not recognise
 */
export async function fetchWebhookSubscriptions(): Promise<WebhookSubscription[]> {
  const json = await jsonFetch<{
    ok?: boolean;
    data?: WebhookSubscription[] | { subscriptions: WebhookSubscription[] };
    subscriptions?: WebhookSubscription[];
  }>("/api/backend/webhooks/dashboard/subscriptions");
  const payload = json.data ?? json;
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object" && "subscriptions" in payload) {
    return (payload as { subscriptions: WebhookSubscription[] }).subscriptions ?? [];
  }
  return [];
}

/**
 * @description Fetches the list of projects for the subscription form
 *              selector. The backend route `GET /api/backend/projects`
 *              does not currently exist; the fetch resolves with `[]`
 *              (selector empty in production) instead of surfacing a
 *              hard error.
 * @returns The projects, or an empty list when the request fails
 */
export async function fetchProjectsForSubscriptionForm(): Promise<
  Array<{ id: string; name: string }>
> {
  try {
    const res = await fetch("/api/backend/projects", { credentials: "include" });
    if (!res.ok) return [];
    return (await res.json()) as Array<{ id: string; name: string }>;
  } catch {
    return [];
  }
}

/**
 * @description Creates a webhook subscription for a provider.
 * @param input - The provider, its event types and the optional project and verify token
 * @returns The created subscription
 */
export async function createWebhookSubscription(
  input: CreateWebhookSubscriptionInput
): Promise<WebhookSubscription> {
  return jsonFetch<WebhookSubscription>("/api/backend/webhooks/subscriptions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

/**
 * @description Updates a webhook subscription.
 * @param input - The subscription id and the fields to change
 */
export async function updateWebhookSubscription(input: {
  id: string;
  data: UpdateWebhookSubscriptionInput;
}): Promise<void> {
  await jsonFetch<unknown>(`/api/backend/webhooks/subscriptions/${input.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input.data),
  });
}

/**
 * @description Deletes a webhook subscription.
 * @param id - The subscription id
 */
export async function deleteWebhookSubscription(id: string): Promise<void> {
  await jsonFetch<unknown>(`/api/backend/webhooks/subscriptions/${id}`, {
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Webhook events
// ---------------------------------------------------------------------------

/**
 * @description Fetches one page of webhook events with the given filters.
 * @param filters - Pagination and the provider, status and search filters
 * @returns The page of events, with a default pagination when the response omits it
 */
export async function fetchWebhookEvents(
  filters: WebhookEventsFilters
): Promise<WebhookEventsPage> {
  const params = new URLSearchParams();
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.provider && filters.provider !== "all") params.set("provider", filters.provider);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);
  if (filters.search) params.set("search", filters.search);

  const json = await jsonFetch<{
    ok?: boolean;
    data?: WebhookEventsPage;
    events?: WebhookEvent[];
    pagination?: WebhookEventsPage["pagination"];
  }>(`/api/backend/webhooks/dashboard/events?${params}`);

  const payload = json.data ?? json;
  return {
    events: (payload as WebhookEventsPage).events ?? [],
    pagination: (payload as WebhookEventsPage).pagination ?? {
      page: 1,
      limit: 20,
      total: 0,
      pages: 0,
    },
  };
}

/**
 * @description Fetches one webhook event.
 * @param eventId - The event id
 * @returns The event
 */
export async function fetchWebhookEventDetail(eventId: string): Promise<WebhookEvent> {
  return jsonFetch<WebhookEvent>(`/api/backend/webhooks/dashboard/events/${eventId}`);
}

/**
 * @description Downloads the webhook events that match the filters.
 * @param filters - The provider and status filters
 * @returns The export file
 */
export async function exportWebhookEvents(filters: {
  provider?: string | undefined;
  status?: string | undefined;
}): Promise<Blob> {
  const params = new URLSearchParams();
  if (filters.provider && filters.provider !== "all") params.set("provider", filters.provider);
  if (filters.status && filters.status !== "all") params.set("status", filters.status);

  const res = await fetch(`/api/backend/webhooks/dashboard/export?${params}`, {
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw ApiError.fromResponse(res.status, body);
  }
  return res.blob();
}

// ---------------------------------------------------------------------------
// Webhook DLQ
// ---------------------------------------------------------------------------

/**
 * @description Fetches one page of the webhook dead-letter queue with the given filters.
 * @param filters - Pagination and the provider and search filters
 * @returns The page of dead-letter events, with a default pagination when the response omits it
 */
export async function fetchWebhookDeadLetter(filters: DeadLetterFilters): Promise<DeadLetterPage> {
  const params = new URLSearchParams();
  if (filters.page) params.set("page", String(filters.page));
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.provider && filters.provider !== "all") params.set("provider", filters.provider);
  if (filters.search) params.set("search", filters.search);

  const json = await jsonFetch<{
    ok?: boolean;
    data?: DeadLetterPage;
    events?: DeadLetterPage["events"];
    pagination?: DeadLetterPage["pagination"];
  }>(`/api/backend/webhooks/dashboard/dead-letter?${params}`);

  const payload = json.data ?? json;
  return {
    events: (payload as DeadLetterPage).events ?? [],
    pagination: (payload as DeadLetterPage).pagination ?? {
      page: 1,
      limit: 20,
      total: 0,
      pages: 0,
    },
  };
}

/**
 * @description Retries one event of the webhook dead-letter queue.
 * @param eventId - The dead-letter event id
 */
export async function retryWebhookDeadLetter(eventId: string): Promise<void> {
  await jsonFetch<unknown>(`/api/backend/webhooks/dashboard/dead-letter/${eventId}/retry`, {
    method: "POST",
  });
}

/**
 * @description Retries every event of the webhook dead-letter queue.
 */
export async function retryAllWebhookDeadLetter(): Promise<void> {
  await jsonFetch<unknown>("/api/backend/webhooks/dashboard/dead-letter/retry-all", {
    method: "POST",
  });
}
