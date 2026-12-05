/**
 * @file outboxPage.test.tsx
 * @description Pins the outbox page: its title from the catalog, the dead-letter panel it mounts
 *   with the entries the list request returns, the retry, resolve and next-page requests it sends
 *   through the portal's backend proxy with the session cookie and the entry's id, and the
 *   access-denied screen and the error with a working retry it shows in place of the panel when
 *   the list request fails. Mocks `global.fetch`; next-intl's navigation and the current user, an
 *   administrator who holds `system:monitor` and `system:configure`, are stand-ins.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import type { AnchorHTMLAttributes } from "react";
import { ApiError, getErrorMessage } from "@packages/api-errors";
import enMessages from "@/messages/en.json";
import OutboxPage from "@/app/[locale]/(dashboard)/outbox/page";
import type { OutboxDeadLetterEntry, OutboxDeadLetterPage } from "@/hooks/api/useOutboxDeadLetter";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** The permissions of an administrator who lists the entries and retries or resolves them. */
const viewer = vi.hoisted(() => ({ permissions: ["system:monitor", "system:configure"] }));

vi.mock("@/providers/AuthProvider", () => ({
  useCurrentUser: () => ({
    hasPermission: (permission: string) => viewer.permissions.includes(permission),
  }),
}));

const PANEL = enMessages.outbox.deadLetter;
const LIST_URL = "/api/backend/admin/outbox/dead-letter?page=1&limit=20";
const NOW = new Date(2026, 11, 4, 12, 0);

const mockFetch = vi.fn();

function makeEntry(overrides: Partial<OutboxDeadLetterEntry> = {}): OutboxDeadLetterEntry {
  return {
    id: "ob-1",
    eventType: "PostScheduled",
    aggregateId: "post-0123456789abcdef",
    failureReason: "connection refused",
    retryCount: 3,
    firstFailedAt: new Date(2026, 11, 2, 12, 0).toISOString(),
    archivedAt: new Date(2026, 11, 3, 12, 0).toISOString(),
    ...overrides,
  };
}

function makePage(overrides: Partial<OutboxDeadLetterPage> = {}): OutboxDeadLetterPage {
  return { items: [makeEntry()], total: 1, page: 1, limit: 20, ...overrides };
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

function errorBody(message: string): string {
  return JSON.stringify({ error: { message } });
}

function errorResponse(status: number, message: string): Response {
  return {
    ok: false,
    status,
    json: () => Promise.resolve(JSON.parse(errorBody(message))),
    text: () => Promise.resolve(errorBody(message)),
  } as unknown as Response;
}

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, refetchOnWindowFocus: false },
      mutations: { retry: false },
    },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale="en" messages={enMessages} now={NOW}>
        <OutboxPage />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  mockFetch.mockReset();
  vi.stubGlobal("fetch", mockFetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("outbox page", () => {
  it("titles the page from the catalog and mounts the dead-letter panel with the fetched entries", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, data: makePage() }));

    renderPage();

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(enMessages.nav.outbox);
    const panel = screen.getByRole("region", { name: PANEL.title });
    await waitFor(() =>
      expect(within(panel).getByRole("table")).toHaveTextContent("PostScheduled")
    );
    expect(mockFetch.mock.calls[0]).toEqual([LIST_URL, { credentials: "include" }]);
  });

  it("retries an entry through the backend proxy with its id and the session cookie", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, data: makePage() }));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: PANEL.retry }));

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith("/api/backend/admin/outbox/dead-letter/ob-1/retry", {
        method: "POST",
        credentials: "include",
      })
    );
  });

  it("resolves an entry through the backend proxy with its id and the session cookie", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, data: makePage() }));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: PANEL.resolve }));

    await waitFor(() =>
      expect(mockFetch).toHaveBeenCalledWith("/api/backend/admin/outbox/dead-letter/ob-1/resolve", {
        method: "POST",
        credentials: "include",
      })
    );
  });

  it("requests the next page of entries when the administrator moves forward", async () => {
    mockFetch.mockResolvedValue(jsonResponse({ ok: true, data: makePage({ total: 45 }) }));
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: PANEL.nextPage }));

    await waitFor(() =>
      expect(mockFetch.mock.calls.map((call) => call[0])).toEqual([
        LIST_URL,
        "/api/backend/admin/outbox/dead-letter?page=2&limit=20",
      ])
    );
  });

  it("shows the access-denied screen in place of the panel when the list request is refused", async () => {
    mockFetch.mockResolvedValue(errorResponse(403, "Forbidden"));

    renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(enMessages.errors.permissionDenied);
    expect(screen.queryByRole("region", { name: PANEL.title })).toBeNull();
  });

  it("shows the error with a retry that reloads the list when the list request fails", async () => {
    mockFetch
      .mockResolvedValueOnce(errorResponse(500, "Boom"))
      .mockResolvedValue(jsonResponse({ ok: true, data: makePage() }));
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(getErrorMessage(ApiError.fromResponse(500, errorBody("Boom"))));

    fireEvent.click(within(alert).getByRole("button", { name: enMessages.common.retry }));

    const panel = await screen.findByRole("region", { name: PANEL.title });
    await waitFor(() =>
      expect(within(panel).getByRole("table")).toHaveTextContent("PostScheduled")
    );
  });
});
