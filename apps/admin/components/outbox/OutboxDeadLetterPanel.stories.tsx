/**
 * @file OutboxDeadLetterPanel.stories.tsx
 * @description Storybook stories for OutboxDeadLetterPanel, the page section of the outbox events
 *              that exhausted their retries: a filled page of entries of the shape the list
 *              endpoint sends, which shows each failure reason and whose retry and resolve actions
 *              report the entry's id, a page that spans more than one and asks for the next, the loading
 *              state, the empty state, a page with both actions in flight, and the same page for a
 *              viewer without `system:configure`, who sees the entries and no action.
 *              Each story renders inside the portal's AuthProvider, whose permissions request is
 *              answered with the story's viewer; every story but ReadOnlyViewer shows a
 *              SUPER_ADMIN, who holds every permission.
 *              States covered: default (Filled, Paginated), loading (Loading), empty (Empty),
 *              disabled (ActionsInFlight), read-only (ReadOnlyViewer).
 *              Absent by decision: error, because the panel has no error state of its own; the
 *              outbox page renders a failed list request in its place.
 * @layer infrastructure
 */
import type { Decorator, Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import enMessages from "@/messages/en.json";
import type { OutboxDeadLetterEntry, OutboxDeadLetterPage } from "@/hooks/api/useOutboxDeadLetter";
import { AuthProvider } from "@/providers/AuthProvider";
import { OutboxDeadLetterPanel } from "./OutboxDeadLetterPanel";

const TEXT = enMessages.outbox.deadLetter;

/** The portal's request for the signed-in administrator's permissions. */
const PERMISSIONS_URL = "/api/backend/auth/permissions";

/** The administrator a story shows the panel to: their role and the permissions the portal reads. */
interface StoryViewer {
  role: string;
  permissions: string[];
}

/** Holds every permission, so the panel shows the retry and the resolve actions. */
const SUPER_ADMIN: StoryViewer = { role: "SUPER_ADMIN", permissions: [] };

/** Holds `system:monitor` alone: the server lets them list the entries and nothing more. */
const MONITOR: StoryViewer = { role: "ADMIN", permissions: ["system:monitor"] };

/** Renders the story inside the portal's AuthProvider, signed in as `viewer`. */
const signedInAs =
  (viewer: StoryViewer): Decorator =>
  (Story) => (
    <AuthProvider userId="admin-story" userName="Story Administrator" userRole={viewer.role}>
      <Story />
    </AuthProvider>
  );

/**
 * Answers the provider's permissions request with `viewer`'s permissions while the story runs,
 * and hands every other request to the browser.
 */
const answerPermissionsFor = (viewer: StoryViewer) => () => {
  const browserFetch = globalThis.fetch;
  globalThis.fetch = fn(async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input) === PERMISSIONS_URL
      ? Response.json({ ok: true, data: { permissions: viewer.permissions } })
      : browserFetch(input, init)
  );
  return () => {
    globalThis.fetch = browserFetch;
  };
};

const makeEntry = (overrides: Partial<OutboxDeadLetterEntry> = {}): OutboxDeadLetterEntry => ({
  id: "ob-001",
  eventType: "PostScheduled",
  aggregateId: "post-7f3c9a2e41b8",
  failureReason: "Provider rejected the request: token expired",
  retryCount: 5,
  firstFailedAt: "2026-11-29T22:40:00Z",
  archivedAt: "2026-11-30T08:15:00Z",
  ...overrides,
});

const makePage = (overrides: Partial<OutboxDeadLetterPage> = {}): OutboxDeadLetterPage => ({
  items: [
    makeEntry(),
    makeEntry({
      id: "ob-002",
      eventType: "PostPublished",
      aggregateId: "post-1d0e5b77c903",
      failureReason: "Relay gave up after 5 attempts: connection refused",
      retryCount: 3,
    }),
  ],
  total: 2,
  page: 1,
  limit: 20,
  ...overrides,
});

const meta = {
  title: "Admin/Outbox/OutboxDeadLetterPanel",
  component: OutboxDeadLetterPanel,
  decorators: [signedInAs(SUPER_ADMIN)],
  beforeEach: answerPermissionsFor(SUPER_ADMIN),
  args: {
    data: makePage(),
    isLoading: false,
    page: 1,
    onPageChange: fn(),
    onRetry: fn(),
    onResolve: fn(),
    isRetrying: false,
    isResolving: false,
  },
} satisfies Meta<typeof OutboxDeadLetterPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Filled: Story = {
  play: async ({ canvas, args }) => {
    const row = canvas.getByRole("row", { name: /PostPublished/ });
    await expect(within(row).getByTitle(/connection refused/)).toHaveTextContent(
      "Relay gave up after 5 attempts: connection refused"
    );
    await userEvent.click(within(row).getByRole("button", { name: TEXT.retry }));
    await userEvent.click(within(row).getByRole("button", { name: TEXT.resolve }));
    await expect(args.onRetry).toHaveBeenCalledWith("ob-002");
    await expect(args.onResolve).toHaveBeenCalledWith("ob-002");
  },
};

export const Paginated: Story = {
  args: { data: makePage({ total: 45 }) },
  play: async ({ canvas, args }) => {
    await expect(canvas.getByRole("button", { name: TEXT.previousPage })).toBeDisabled();
    await userEvent.click(canvas.getByRole("button", { name: TEXT.nextPage }));
    await expect(args.onPageChange).toHaveBeenCalledWith(2);
  },
};

export const Loading: Story = {
  args: { data: undefined, isLoading: true },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("status")).toHaveTextContent(TEXT.loading);
    await expect(canvas.queryByRole("table")).toBeNull();
  },
};

export const Empty: Story = {
  args: { data: makePage({ items: [], total: 0 }) },
  play: async ({ canvas }) => {
    await expect(canvas.getByRole("region", { name: TEXT.title })).toHaveTextContent(TEXT.empty);
    await expect(canvas.queryByRole("table")).toBeNull();
  },
};

export const ActionsInFlight: Story = {
  args: { isRetrying: true, isResolving: true },
  play: async ({ canvas }) => {
    const actions = [
      ...canvas.getAllByRole("button", { name: TEXT.retry }),
      ...canvas.getAllByRole("button", { name: TEXT.resolve }),
    ];
    await expect(actions.map((button) => button.hasAttribute("disabled"))).toEqual([
      true,
      true,
      true,
      true,
    ]);
  },
};

export const ReadOnlyViewer: Story = {
  decorators: [signedInAs(MONITOR)],
  beforeEach: answerPermissionsFor(MONITOR),
  play: async ({ canvas }) => {
    const row = canvas.getByRole("row", { name: /PostPublished/ });
    await expect(within(row).getByTitle(/connection refused/)).toHaveTextContent(
      "Relay gave up after 5 attempts: connection refused"
    );
    await expect(canvas.queryAllByRole("button", { name: TEXT.retry })).toEqual([]);
    await expect(canvas.queryAllByRole("button", { name: TEXT.resolve })).toEqual([]);
  },
};
