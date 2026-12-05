/**
 * @file OutboxDeadLetterPanel.test.tsx
 * @description Pins the outbox dead-letter panel: its loading, empty and filled states for entries
 *   of the shape the list endpoint sends, with the failure reason and when each event first failed
 *   and reached the dead-letter table, a dash for a date that does not parse, the total beside its
 *   heading, the retry and resolve actions shown only to a viewer who holds `system:configure`,
 *   called with the entry's id and disabled while one is in flight, the pagination it shows only
 *   past one page, and its texts and relative dates read in the interface's language on both
 *   locales. Dates are built from local wall-clock parts against a fixed `now`, so the assertions
 *   hold in any time zone. The current user is a stand-in whose permissions each test sets.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps } from "react";
import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";
import { OutboxDeadLetterPanel } from "@/components/outbox/OutboxDeadLetterPanel";
import type { OutboxDeadLetterEntry, OutboxDeadLetterPage } from "@/hooks/api/useOutboxDeadLetter";

/** The permissions the viewing administrator holds, as `useCurrentUser` reports them. */
const viewer = vi.hoisted(() => ({ permissions: [] as string[] }));

vi.mock("@/providers/AuthProvider", () => ({
  useCurrentUser: () => ({
    hasPermission: (permission: string) => viewer.permissions.includes(permission),
  }),
}));

/** An administrator who monitors the system and changes it: the server lets them retry and resolve. */
const OPERATOR_PERMISSIONS = ["system:monitor", "system:configure"];

/** An administrator who monitors the system only: the server lets them list and nothing more. */
const MONITOR_PERMISSIONS = ["system:monitor"];

const CATALOGS = { en: enMessages, es: esMessages } as const;
const EN = enMessages.outbox.deadLetter;
const ES = esMessages.outbox.deadLetter;

const NOW = new Date(2026, 11, 4, 12, 0);
const TWO_DAYS_AGO = new Date(2026, 11, 2, 12, 0).toISOString();
const ONE_DAY_AGO = new Date(2026, 11, 3, 12, 0).toISOString();
const FAILURE_REASON = "Relay gave up after 5 attempts: connection refused";

const onRetry = vi.fn();
const onResolve = vi.fn();
const onPageChange = vi.fn();

type PanelProps = ComponentProps<typeof OutboxDeadLetterPanel>;

function makeEntry(overrides: Partial<OutboxDeadLetterEntry> = {}): OutboxDeadLetterEntry {
  return {
    id: "ob-1",
    eventType: "PostScheduled",
    aggregateId: "post-0123456789abcdef",
    failureReason: FAILURE_REASON,
    retryCount: 3,
    firstFailedAt: TWO_DAYS_AGO,
    archivedAt: ONE_DAY_AGO,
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

function renderPanel(props: PanelProps, locale: keyof typeof CATALOGS = "en") {
  render(
    <NextIntlClientProvider locale={locale} messages={CATALOGS[locale]} now={NOW}>
      <OutboxDeadLetterPanel {...props} />
    </NextIntlClientProvider>
  );
}

/** The text of each cell of each row of the panel's table, header row first. */
function tableText(): (string | null)[][] {
  return within(screen.getByRole("table"))
    .getAllByRole("row")
    .map((row) => Array.from(row.querySelectorAll("th, td"), (cell) => cell.textContent));
}

/** The table row that holds the given event type. */
function rowOf(eventType: string): HTMLElement {
  const row = screen.getByText(eventType).closest("tr");
  if (!row) throw new Error(`no row holds ${eventType}`);
  return row;
}

beforeEach(() => {
  onRetry.mockReset();
  onResolve.mockReset();
  onPageChange.mockReset();
  viewer.permissions = [...OPERATOR_PERMISSIONS];
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("OutboxDeadLetterPanel states", () => {
  it("announces the loading with its catalog label and shows no table while the first page loads", () => {
    renderPanel(makeProps({ data: undefined, isLoading: true }));

    expect(screen.getByRole("status")).toHaveTextContent(EN.loading);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says there are no entries, and shows no table, when the page holds none", () => {
    renderPanel(makeProps({ data: makePage({ items: [], total: 0 }) }));

    expect(screen.getByRole("region", { name: EN.title })).toHaveTextContent(EN.empty);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("lists each entry with when it first failed and reached the dead-letter table, its event type, shortened aggregate id, failure reason and retries", () => {
    renderPanel(makeProps());

    expect(tableText()).toEqual([
      [
        EN.table.firstFailed,
        EN.table.archived,
        EN.table.eventType,
        EN.table.aggregateId,
        EN.table.failureReason,
        EN.table.retries,
        EN.table.actions,
      ],
      [
        "2 days ago",
        "1 day ago",
        "PostScheduled",
        "post-0123456...",
        FAILURE_REASON,
        "3",
        EN.resolve,
      ],
    ]);
    expect(screen.getByText("post-0123456...")).toHaveAttribute("title", "post-0123456789abcdef");
    expect(screen.getByText(FAILURE_REASON)).toHaveAttribute("title", FAILURE_REASON);
  });

  it("shows a dash in place of a date that does not parse, without throwing or reporting an error", () => {
    const consoleError = vi.spyOn(console, "error");

    renderPanel(
      makeProps({ data: makePage({ items: [makeEntry({ firstFailedAt: "not-a-date" })] }) })
    );

    expect(tableText()[1]?.slice(0, 3)).toEqual(["-", "1 day ago", "PostScheduled"]);
    expect(screen.queryByText(/Invalid Date/)).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("shows the total of unresolved entries beside its heading", () => {
    renderPanel(makeProps({ data: makePage({ total: 45 }) }));

    const heading = screen.getByRole("heading", { name: EN.title });
    expect(heading.parentElement).toHaveTextContent(`${EN.title}45`);
  });
});

describe("OutboxDeadLetterPanel actions", () => {
  it("shows each entry's retry and resolve actions to a viewer who holds system:configure", () => {
    viewer.permissions = [...OPERATOR_PERMISSIONS];

    renderPanel(makeProps());

    expect(
      within(rowOf("PostScheduled"))
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label") ?? button.textContent)
    ).toEqual([EN.retry, EN.resolve]);
  });

  it("shows neither the retry nor the resolve action to a viewer without system:configure, and still lists the entry", () => {
    viewer.permissions = [...MONITOR_PERMISSIONS];

    renderPanel(makeProps());

    expect(tableText()[1]).toEqual([
      "2 days ago",
      "1 day ago",
      "PostScheduled",
      "post-0123456...",
      FAILURE_REASON,
      "3",
      "",
    ]);
    expect(screen.queryAllByRole("button", { name: EN.retry })).toEqual([]);
    expect(screen.queryAllByRole("button", { name: EN.resolve })).toEqual([]);
  });

  it("calls retry with the entry's id when that entry's retry action is pressed", () => {
    renderPanel(
      makeProps({
        data: makePage({
          items: [makeEntry(), makeEntry({ id: "ob-2", eventType: "PostPublished" })],
          total: 2,
        }),
      })
    );

    fireEvent.click(within(rowOf("PostPublished")).getByRole("button", { name: EN.retry }));

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledWith("ob-2");
    expect(onResolve).not.toHaveBeenCalled();
  });

  it("calls resolve with the entry's id when that entry's resolve action is pressed", () => {
    renderPanel(
      makeProps({
        data: makePage({
          items: [makeEntry(), makeEntry({ id: "ob-2", eventType: "PostPublished" })],
          total: 2,
        }),
      })
    );

    fireEvent.click(within(rowOf("PostPublished")).getByRole("button", { name: EN.resolve }));

    expect(onResolve).toHaveBeenCalledTimes(1);
    expect(onResolve).toHaveBeenCalledWith("ob-2");
    expect(onRetry).not.toHaveBeenCalled();
  });

  it("disables the retry actions, and keeps resolve available, while a retry is in flight", () => {
    renderPanel(makeProps({ isRetrying: true }));

    expect(screen.getByRole("button", { name: EN.retry })).toBeDisabled();
    expect(screen.getByRole("button", { name: EN.resolve })).toBeEnabled();
  });

  it("disables the resolve actions, and keeps retry available, while a resolve is in flight", () => {
    renderPanel(makeProps({ isResolving: true }));

    expect(screen.getByRole("button", { name: EN.resolve })).toBeDisabled();
    expect(screen.getByRole("button", { name: EN.retry })).toBeEnabled();
  });
});

describe("OutboxDeadLetterPanel pagination", () => {
  it("shows no pagination when every entry fits on one page", () => {
    renderPanel(makeProps({ data: makePage({ total: 20, limit: 20 }) }));

    expect(screen.queryByRole("button", { name: EN.nextPage })).toBeNull();
    expect(screen.queryByRole("button", { name: EN.previousPage })).toBeNull();
  });

  it("asks for the page after and the page before the one it shows", () => {
    renderPanel(makeProps({ data: makePage({ total: 45, page: 2 }), page: 2 }));

    fireEvent.click(screen.getByRole("button", { name: EN.nextPage }));
    fireEvent.click(screen.getByRole("button", { name: EN.previousPage }));

    expect(onPageChange.mock.calls).toEqual([[3], [1]]);
    expect(screen.getByRole("button", { name: EN.nextPage }).parentElement).toHaveTextContent(
      "Page 2"
    );
  });

  it("disables the previous action on the first page", () => {
    renderPanel(makeProps({ data: makePage({ total: 45 }), page: 1 }));

    expect(screen.getByRole("button", { name: EN.previousPage })).toBeDisabled();
    expect(screen.getByRole("button", { name: EN.nextPage })).toBeEnabled();
  });

  it("disables the next action on the last page", () => {
    renderPanel(makeProps({ data: makePage({ total: 45, page: 3 }), page: 3 }));

    expect(screen.getByRole("button", { name: EN.nextPage })).toBeDisabled();
    expect(screen.getByRole("button", { name: EN.previousPage })).toBeEnabled();
  });

  it("keeps the previous-page action when a page beyond the first holds no entry", () => {
    renderPanel(makeProps({ data: makePage({ items: [], total: 20, page: 2 }), page: 2 }));

    expect(screen.getByText(EN.empty)).toBeVisible();
    expect(screen.getByRole("button", { name: EN.previousPage })).toBeEnabled();
    expect(screen.getByRole("button", { name: EN.nextPage })).toBeDisabled();
  });

  it("shows no page action when the first page holds no entry", () => {
    renderPanel(makeProps({ data: makePage({ items: [], total: 0 }) }));

    expect(screen.getByText(EN.empty)).toBeVisible();
    expect(screen.queryByRole("button", { name: EN.previousPage })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: EN.nextPage })).not.toBeInTheDocument();
  });
});

/** The relative-time wording the Spanish interface must show, taken from the platform and not typed here. */
const SPANISH_RELATIVE_TIME = new Intl.RelativeTimeFormat("es", { numeric: "always" });

describe("OutboxDeadLetterPanel on the Spanish interface", () => {
  it("reads its heading, columns, actions, page and relative dates from the Spanish catalog", () => {
    renderPanel(makeProps({ data: makePage({ total: 45, page: 2 }), page: 2 }), "es");

    expect(screen.getByRole("region", { name: ES.title })).toBeVisible();
    expect(tableText()).toEqual([
      [
        ES.table.firstFailed,
        ES.table.archived,
        ES.table.eventType,
        ES.table.aggregateId,
        ES.table.failureReason,
        ES.table.retries,
        ES.table.actions,
      ],
      [
        SPANISH_RELATIVE_TIME.format(-2, "day"),
        SPANISH_RELATIVE_TIME.format(-1, "day"),
        "PostScheduled",
        "post-0123456...",
        FAILURE_REASON,
        "3",
        ES.resolve,
      ],
    ]);
    expect(screen.getByRole("button", { name: ES.retry })).toBeEnabled();
    expect(screen.getByRole("button", { name: ES.nextPage }).parentElement).toHaveTextContent(
      ES.page.replace("{page}", "2")
    );
  });
});
