/**
 * @file OutboxDeadLetterPanelPermissions.test.tsx
 * @description Pins when the outbox dead-letter panel offers its retry and resolve actions inside
 *   the portal's real `AuthProvider`, whose request for the current user's permissions a double of
 *   `fetch` answers: neither action while that request is pending, neither when it fails, and both
 *   once it answers with `system:configure`. A request to any other URL throws, so a request the
 *   case does not expect fails it. The viewer is an `ADMIN`, a role that grants nothing in the
 *   portal by its name, so the permissions the request returns decide alone. A reader of the
 *   provider's context shows whether the request has settled, so each assertion is made in the
 *   state its title names.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import enMessages from "@/messages/en.json";
import { AuthProvider, useCurrentUser } from "@/providers/AuthProvider";
import { OutboxDeadLetterPanel } from "@/components/outbox/OutboxDeadLetterPanel";
import type { OutboxDeadLetterEntry, OutboxDeadLetterPage } from "@/hooks/api/useOutboxDeadLetter";

const EN = enMessages.outbox.deadLetter;

/** The portal's request for the signed-in administrator's permissions. */
const PERMISSIONS_URL = "/api/backend/auth/permissions";

/** An administrator who monitors the system and changes it: the server lets them retry and resolve. */
const OPERATOR_PERMISSIONS = ["system:monitor", "system:configure"];

const NOW = new Date(2026, 11, 4, 12, 0);

/** What the context reader shows before and after the permissions request settles. */
const PERMISSIONS_LOADING = "permissions loading";
const PERMISSIONS_SETTLED = "permissions settled";

/** The portal's `fetch`, answered by each test through one of the helpers below. */
const fetchDouble = vi.fn<typeof fetch>();

const onRetry = vi.fn();
const onResolve = vi.fn();
const onPageChange = vi.fn();

/** Releases each permissions request a test held open, so none outlives its test. */
const heldRequests: Array<() => void> = [];

type PanelProps = ComponentProps<typeof OutboxDeadLetterPanel>;
type Viewer = Omit<ComponentProps<typeof AuthProvider>, "children">;

function makeViewer(overrides: Partial<Viewer> = {}): Viewer {
  return { userId: "admin-1", userName: "Outbox Administrator", userRole: "ADMIN", ...overrides };
}

function makeEntry(overrides: Partial<OutboxDeadLetterEntry> = {}): OutboxDeadLetterEntry {
  return {
    id: "ob-1",
    eventType: "PostScheduled",
    aggregateId: "post-0123456789abcdef",
    failureReason: "Relay gave up after 5 attempts: connection refused",
    retryCount: 3,
    firstFailedAt: new Date(2026, 11, 2, 12, 0).toISOString(),
    archivedAt: new Date(2026, 11, 3, 12, 0).toISOString(),
    ...overrides,
  };
}

function makePage(overrides: Partial<OutboxDeadLetterPage> = {}): OutboxDeadLetterPage {
  return { items: [makeEntry()], total: 1, page: 1, limit: 20, ...overrides };
}

function makeProps(overrides: Partial<PanelProps> = {}): PanelProps {
  return {
    data: makePage(),
    isLoading: false,
    page: 1,
    onPageChange,
    onRetry,
    onResolve,
    isRetrying: false,
    isResolving: false,
    ...overrides,
  };
}

const LOAD_STATE_TEST_ID = "permissions-load-state";

/** Shows whether the provider has settled the permissions request the panel's actions wait on. */
function PermissionsLoadState() {
  const { permissionsLoaded } = useCurrentUser();
  return (
    <p data-testid={LOAD_STATE_TEST_ID}>
      {permissionsLoaded ? PERMISSIONS_SETTLED : PERMISSIONS_LOADING}
    </p>
  );
}

function renderPanelFor(viewer: Viewer) {
  render(
    <NextIntlClientProvider locale="en" messages={enMessages} now={NOW}>
      <AuthProvider {...viewer}>
        <PermissionsLoadState />
        <OutboxDeadLetterPanel {...makeProps()} />
      </AuthProvider>
    </NextIntlClientProvider>
  );
}

/**
 * Where the provider's permissions request stands, and the accessible name of every button the
 * panel shows; one entry on one page has no page action, so every button is an entry's action.
 */
function panelState(): { permissions: string | null; actions: string[] } {
  return {
    permissions: screen.getByTestId(LOAD_STATE_TEST_ID).textContent,
    actions: screen
      .queryAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? button.textContent ?? ""),
  };
}

function requestUrlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

/**
 * Answers the permissions request with what `answer` resolves to. A request to any other URL
 * throws where it is made, as no stand-in answers it.
 */
function answerPermissionsRequestWith(answer: () => Promise<Response>): void {
  fetchDouble.mockImplementation((input) => {
    const url = requestUrlOf(input);
    if (url !== PERMISSIONS_URL) {
      throw new Error(`No stand-in answers a request to ${url}`);
    }
    return answer();
  });
}

/** Answers the permissions request with `permissions`, as the API's success body carries them. */
function answerPermissions(permissions: string[]): void {
  answerPermissionsRequestWith(async () => Response.json({ ok: true, data: { permissions } }));
}

/** Answers the permissions request with a server error. */
function failPermissionsRequest(): void {
  answerPermissionsRequestWith(async () => new Response(null, { status: 500 }));
}

/**
 * Holds the permissions request open until the test ends, and resolves the returned promise once
 * the provider has made the request.
 */
function holdPermissionsRequest(): Promise<void> {
  let release: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  heldRequests.push(release);
  return new Promise<void>((arrived) => {
    answerPermissionsRequestWith(async () => {
      arrived();
      await released;
      return Response.json({ ok: true, data: { permissions: [] } });
    });
  });
}

beforeEach(() => {
  onRetry.mockReset();
  onResolve.mockReset();
  onPageChange.mockReset();
  fetchDouble.mockReset();
  vi.stubGlobal("fetch", fetchDouble);
});

afterEach(() => {
  // Unmounted first, so a released request settles no state outside the test's act.
  cleanup();
  heldRequests.splice(0).forEach((release) => release());
  vi.unstubAllGlobals();
});

describe("OutboxDeadLetterPanel actions inside the portal's AuthProvider", () => {
  it("shows neither the retry nor the resolve action while the current user's permissions are loading", async () => {
    const requestArrived = holdPermissionsRequest();

    renderPanelFor(makeViewer());
    await requestArrived;

    expect(panelState()).toEqual({ permissions: PERMISSIONS_LOADING, actions: [] });
  });

  it("shows neither the retry nor the resolve action when the permissions request fails", async () => {
    failPermissionsRequest();

    renderPanelFor(makeViewer());
    await screen.findByText(PERMISSIONS_SETTLED);

    expect(panelState()).toEqual({ permissions: PERMISSIONS_SETTLED, actions: [] });
  });

  it("shows the retry and the resolve actions once the permissions request answers with system:configure", async () => {
    answerPermissions(OPERATOR_PERMISSIONS);

    renderPanelFor(makeViewer());
    await screen.findByText(PERMISSIONS_SETTLED);

    expect(panelState()).toEqual({
      permissions: PERMISSIONS_SETTLED,
      actions: [EN.retry, EN.resolve],
    });
  });
});
