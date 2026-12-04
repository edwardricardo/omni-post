/**
 * @file useOutboxDeadLetter.test.tsx
 * @description Tests for the outbox dead-letter hook module: the paginated list of the outbox
 *              events that exhausted their retries, the retry and resolve mutations, the query key
 *              the list is cached under, the refetch of that list after either mutation, the
 *              encoding of an entry's id in the retry and resolve paths, and the structured error
 *              a failed list request rejects with. Mocks `global.fetch`, since the api layer is a
 *              thin wrapper around it.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import {
  useOutboxDeadLetter,
  useRetryOutboxDlq,
  useResolveOutboxDlq,
  type OutboxDeadLetterEntry,
  type OutboxDeadLetterPage,
} from "@/hooks/api/useOutboxDeadLetter";

const mockFetch = vi.fn();

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    blob: () => Promise.resolve(new Blob([JSON.stringify(body)], { type: "application/json" })),
  } as unknown as Response;
}

function errorResponse(status: number, message = "Error"): Response {
  return {
    ok: false,
    status,
    json: () => Promise.resolve({ error: { message } }),
    text: () => Promise.resolve(JSON.stringify({ error: { message } })),
    blob: () => Promise.resolve(new Blob([])),
  } as unknown as Response;
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const LIST_URL = "/api/backend/admin/outbox/dead-letter?page=1&limit=20";

function makeEntry(overrides: Partial<OutboxDeadLetterEntry> = {}): OutboxDeadLetterEntry {
  return {
    id: "ob-1",
    originalEventId: "evt-1",
    eventType: "PostScheduled",
    aggregateId: "agg-1",
    aggregateType: "Post",
    payload: { postId: "agg-1" },
    failureReason: "connection refused",
    retryCount: 3,
    firstFailedAt: "2026-04-24T00:00:00.000Z",
    archivedAt: "2026-04-25T00:00:00.000Z",
    resolvedAt: null,
    resolvedBy: null,
    ...overrides,
  };
}

function makePage(overrides: Partial<OutboxDeadLetterPage> = {}): OutboxDeadLetterPage {
  return { items: [makeEntry()], total: 1, page: 1, limit: 20, ...overrides };
}

/** The wrapper of `createWrapper` with its client returned too, so a test can read the cache. */
function createClientAndWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  }
  return { queryClient, wrapper: Wrapper };
}

// ---------------------------------------------------------------------------
// Query hooks
// ---------------------------------------------------------------------------

describe("useOutboxDeadLetter", () => {
  it("fetches paginated outbox DLQ entries", async () => {
    const page = {
      items: [
        {
          id: "ob-1",
          createdAt: "2026-04-25T00:00:00.000Z",
          eventType: "PostScheduled",
          aggregateId: "agg-1",
          retryCount: 3,
        },
      ],
      total: 1,
      page: 1,
      limit: 20,
    };
    mockFetch.mockResolvedValueOnce(jsonResponse({ ok: true, data: page }));

    const { result } = renderHook(() => useOutboxDeadLetter(1, 20), {
      wrapper: createWrapper(),
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(page);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      "/api/backend/admin/outbox/dead-letter?page=1&limit=20"
    );
  });
});

// ---------------------------------------------------------------------------
// Mutation hooks
// ---------------------------------------------------------------------------

describe("useRetryOutboxDlq", () => {
  it("POSTs to the outbox retry endpoint", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}));

    const { result } = renderHook(() => useRetryOutboxDlq(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.mutateAsync("ob-1");
    });

    expect(mockFetch.mock.calls[0]?.[0]).toBe("/api/backend/admin/outbox/dead-letter/ob-1/retry");
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });

  it("throws when retry response is not ok", async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(500));

    const { result } = renderHook(() => useRetryOutboxDlq(), { wrapper: createWrapper() });

    await expect(
      act(async () => {
        await result.current.mutateAsync("ob-1");
      })
    ).rejects.toThrow("Retry failed");
  });
});

describe("useResolveOutboxDlq", () => {
  it("POSTs to the outbox resolve endpoint", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({}));

    const { result } = renderHook(() => useResolveOutboxDlq(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.mutateAsync("ob-2");
    });

    expect(mockFetch.mock.calls[0]?.[0]).toBe("/api/backend/admin/outbox/dead-letter/ob-2/resolve");
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({ method: "POST" });
  });

  it("throws when resolve response is not ok", async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(500));

    const { result } = renderHook(() => useResolveOutboxDlq(), { wrapper: createWrapper() });

    await expect(
      act(async () => {
        await result.current.mutateAsync("ob-2");
      })
    ).rejects.toThrow("Resolve failed");
  });
});

// ---------------------------------------------------------------------------
// List contract
// ---------------------------------------------------------------------------

describe("useOutboxDeadLetter list contract", () => {
  it("caches the list under the outbox family key with its page and limit", async () => {
    const page = makePage({ page: 2, limit: 50, total: 51 });
    mockFetch.mockResolvedValueOnce(jsonResponse({ ok: true, data: page }));
    const { queryClient, wrapper } = createClientAndWrapper();

    const { result } = renderHook(() => useOutboxDeadLetter(2, 50), { wrapper });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(["outbox", "dead-letter", 2, 50])).toEqual(page);
  });

  it("requests the first page of twenty entries when no page or limit is given", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ ok: true, data: makePage() }));

    const { result } = renderHook(() => useOutboxDeadLetter(), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockFetch.mock.calls[0]?.[0]).toBe(LIST_URL);
  });

  it("sends the session cookie with the list request", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ ok: true, data: makePage() }));

    const { result } = renderHook(() => useOutboxDeadLetter(1, 20), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockFetch.mock.calls[0]?.[1]).toMatchObject({ credentials: "include" });
  });

  it("rejects with an ApiError carrying the status when the list request fails", async () => {
    mockFetch.mockResolvedValueOnce(errorResponse(403, "Forbidden"));

    const { result } = renderHook(() => useOutboxDeadLetter(1, 20), { wrapper: createWrapper() });

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ name: "ApiError", status: 403 });
  });
});

// ---------------------------------------------------------------------------
// Mutation contract
// ---------------------------------------------------------------------------

describe("outbox dead-letter mutations", () => {
  it("encodes an id holding a reserved character where it enters the retry path", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const { result } = renderHook(() => useRetryOutboxDlq(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.mutateAsync("a/b?c#d");
    });

    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      "/api/backend/admin/outbox/dead-letter/a%2Fb%3Fc%23d/retry"
    );
  });

  it("encodes an id holding a reserved character where it enters the resolve path", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ ok: true }));
    const { result } = renderHook(() => useResolveOutboxDlq(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.mutateAsync("a/b?c#d");
    });

    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      "/api/backend/admin/outbox/dead-letter/a%2Fb%3Fc%23d/resolve"
    );
  });

  it("sends the session cookie with the retry and the resolve requests", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true }));
    const { result } = renderHook(
      () => ({ retry: useRetryOutboxDlq(), resolve: useResolveOutboxDlq() }),
      { wrapper: createWrapper() }
    );

    await act(async () => {
      await result.current.retry.mutateAsync("ob-1");
      await result.current.resolve.mutateAsync("ob-2");
    });

    expect(mockFetch.mock.calls.map((call) => call[1])).toEqual([
      { method: "POST", credentials: "include" },
      { method: "POST", credentials: "include" },
    ]);
  });

  it("refetches the outbox list after an entry is retried", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: makePage() }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: makePage({ items: [], total: 0 }) }));
    const { result } = renderHook(
      () => ({ list: useOutboxDeadLetter(1, 20), retry: useRetryOutboxDlq() }),
      { wrapper: createWrapper() }
    );
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await act(async () => {
      await result.current.retry.mutateAsync("ob-1");
    });

    await waitFor(() => expect(result.current.list.data?.total).toBe(0));
    expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
      LIST_URL,
      "/api/backend/admin/outbox/dead-letter/ob-1/retry",
      LIST_URL,
    ]);
  });

  it("refetches the outbox list after an entry is resolved", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: makePage() }))
      .mockResolvedValueOnce(jsonResponse({ ok: true }))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: makePage({ items: [], total: 0 }) }));
    const { result } = renderHook(
      () => ({ list: useOutboxDeadLetter(1, 20), resolve: useResolveOutboxDlq() }),
      { wrapper: createWrapper() }
    );
    await waitFor(() => expect(result.current.list.isSuccess).toBe(true));

    await act(async () => {
      await result.current.resolve.mutateAsync("ob-1");
    });

    await waitFor(() => expect(result.current.list.data?.total).toBe(0));
    expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
      LIST_URL,
      "/api/backend/admin/outbox/dead-letter/ob-1/resolve",
      LIST_URL,
    ]);
  });
});
