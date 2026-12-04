/**
 * @file OutboxDeadLetterPanel.stories.tsx
 * @description Storybook stories for OutboxDeadLetterPanel, the page section of the outbox events
 *              that exhausted their retries: a filled page of entries of the shape the list
 *              endpoint sends, which shows each failure reason and whose retry and resolve actions
 *              report the entry's id, a page that spans more than one and asks for the next, the loading
 *              state, the empty state, and a page with both actions in flight.
 *              States covered: default (Filled, Paginated), loading (Loading), empty (Empty),
 *              disabled (ActionsInFlight).
 *              Absent by decision: error, because the panel has no error state of its own; the
 *              outbox page renders a failed list request in its place.
 * @layer infrastructure
 */
import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import enMessages from "@/messages/en.json";
import type { OutboxDeadLetterEntry, OutboxDeadLetterPage } from "@/hooks/api/useOutboxDeadLetter";
import { OutboxDeadLetterPanel } from "./OutboxDeadLetterPanel";

const TEXT = enMessages.outbox.deadLetter;

const makeEntry = (overrides: Partial<OutboxDeadLetterEntry> = {}): OutboxDeadLetterEntry => ({
  id: "ob-001",
  originalEventId: "evt-001",
  eventType: "PostScheduled",
  aggregateId: "post-7f3c9a2e41b8",
  aggregateType: "Post",
  payload: { postId: "post-7f3c9a2e41b8" },
  failureReason: "Provider rejected the request: token expired",
  retryCount: 5,
  firstFailedAt: "2026-11-29T22:40:00Z",
  archivedAt: "2026-11-30T08:15:00Z",
  resolvedAt: null,
  resolvedBy: null,
  ...overrides,
});

const makePage = (overrides: Partial<OutboxDeadLetterPage> = {}): OutboxDeadLetterPage => ({
  items: [
    makeEntry(),
    makeEntry({
      id: "ob-002",
      originalEventId: "evt-002",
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
