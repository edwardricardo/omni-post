/**
 * @file NotificationBell.test.tsx
 * @description Component tests for the keyboard contract of the notification bell: its panel is a
 *              non-modal popover, so opening it moves the focus inside, and Escape closes it and
 *              gives the focus back to the bell.
 * @layer infrastructure
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AnchorHTMLAttributes } from "react";

import { NotificationBell } from "../../components/notifications/NotificationBell";
import { IntlTestProvider } from "../intl-test-utils";
import { server } from "../mocks/server";

vi.mock("@/i18n/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  Link: ({ children, href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

/** An event stream that never delivers: jsdom has no EventSource, and the panel needs no event. */
class SilentEventSource {
  close(): void {}
}

/** An observer that never reports: jsdom has no ResizeObserver and lays nothing out. */
class SilentResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  vi.stubGlobal("EventSource", SilentEventSource);
  vi.stubGlobal("ResizeObserver", SilentResizeObserver);
});
afterEach(() => {
  server.resetHandlers();
  vi.unstubAllGlobals();
});
afterAll(() => server.close());

/** Renders the bell, opens its panel from the focused bell and returns both. */
async function openPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <IntlTestProvider>
        <NotificationBell />
      </IntlTestProvider>
    </QueryClientProvider>
  );
  const bell = screen.getByRole("button", { name: /^Notificaciones/ });
  bell.focus();
  fireEvent.click(bell);
  const panel = await screen.findByRole("dialog", { name: "Notificaciones" });
  return { bell, panel };
}

describe("NotificationBell — keyboard", () => {
  it("moves the focus into the panel when the bell opens it", async () => {
    const { panel } = await openPanel();

    await waitFor(() => expect(panel).toContainElement(document.activeElement as HTMLElement));
  });

  it("closes the panel and returns the focus to the bell when Escape is pressed", async () => {
    const { bell, panel } = await openPanel();
    await waitFor(() => expect(panel).toContainElement(document.activeElement as HTMLElement));

    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(bell).toHaveFocus());
  });
});
