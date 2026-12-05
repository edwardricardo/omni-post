/**
 * @file jsonFetch.test.ts
 * @description Pins the portal's JSON fetch helper: the parsed body of a 2xx answer, the
 *              `ApiError` built from the status and the body of a failed one, the empty body it
 *              falls back to when a failed answer's text cannot be read, and the request options
 *              it sends (the session cookie by default, a caller's options spread over it). Mocks
 *              `global.fetch`, since the helper is a thin wrapper around it.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ApiError } from "@packages/api-errors";

import { jsonFetch } from "@/lib/api/jsonFetch";

const mockFetch = vi.fn();

const URL_UNDER_TEST = "/api/backend/admin/outbox/dead-letter?page=1&limit=20";

interface ResponseShape {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}

/** A fetch answer with a JSON body; the overrides replace any of its members. */
function makeResponse(overrides: Partial<ResponseShape> = {}): Response {
  const body = { ok: true, data: { total: 0 } };
  const response: ResponseShape = {
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    ...overrides,
  };
  return response as unknown as Response;
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("jsonFetch", () => {
  it("returns the parsed body of a 2xx answer", async () => {
    const body = { ok: true, data: { items: [], total: 3, page: 1, limit: 20 } };
    mockFetch.mockResolvedValueOnce(makeResponse({ json: () => Promise.resolve(body) }));

    const result = await jsonFetch<typeof body>(URL_UNDER_TEST);

    expect(result).toEqual(body);
  });

  it("rejects with the portal's ApiError built from the status and the body of a failed answer", async () => {
    const failedBody = JSON.stringify({
      error: { code: "OUTBOX_ENTRY_MISSING", message: "The entry no longer exists" },
    });
    mockFetch.mockResolvedValueOnce(
      makeResponse({ ok: false, status: 422, text: () => Promise.resolve(failedBody) })
    );

    const failure = jsonFetch<unknown>(URL_UNDER_TEST);

    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      code: "OUTBOX_ENTRY_MISSING",
      message: "The entry no longer exists",
    });
  });

  it("builds the ApiError from an empty body when the failed answer's text cannot be read", async () => {
    mockFetch.mockResolvedValueOnce(
      makeResponse({
        ok: false,
        status: 503,
        text: () => Promise.reject(new Error("body stream already read")),
      })
    );

    const failure = jsonFetch<unknown>(URL_UNDER_TEST);

    await expect(failure).rejects.toEqual(ApiError.fromResponse(503, ""));
    await expect(failure).rejects.toMatchObject({
      status: 503,
      code: null,
      message: "An unexpected error occurred. Please try again.",
    });
  });

  it("sends the session cookie when the caller passes no options", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse());

    await jsonFetch<unknown>(URL_UNDER_TEST);

    expect(mockFetch.mock.calls[0]).toEqual([URL_UNDER_TEST, { credentials: "include" }]);
  });

  it("keeps the session cookie beside the options a caller passes without credentials", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse());

    await jsonFetch<unknown>(URL_UNDER_TEST, { method: "POST" });

    expect(mockFetch.mock.calls[0]).toEqual([
      URL_UNDER_TEST,
      { credentials: "include", method: "POST" },
    ]);
  });

  it("spreads a caller's options over the session cookie default", async () => {
    mockFetch.mockResolvedValueOnce(makeResponse());

    await jsonFetch<unknown>(URL_UNDER_TEST, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    });

    expect(mockFetch.mock.calls[0]).toEqual([
      URL_UNDER_TEST,
      {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
      },
    ]);
  });
});
