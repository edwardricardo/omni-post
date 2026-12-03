/**
 * @file page.test.tsx
 * @description Component tests of the channels page's connect dialog: no dialog is shown until a
 *              provider is chosen, choosing one opens the dialog of that provider, and cancelling
 *              closes it. The backend is served by MSW v2.
 * @layer infrastructure
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import type { Provider } from "@/lib/api/types";
import { ProjectProvider } from "@/providers/ProjectProvider";
import { server } from "@/tests/mocks/server";
import { IntlTestProvider, TEST_CATALOGS } from "@/tests/intl-test-utils";
import ChannelsPage from "./page";

const PROXY = "/api/backend";
const CHANNELS = TEST_CATALOGS.es.channels.components;
const ACCOUNT_ID = "acc-channels-1";
const PROJECT_ID = "proj-channels-3";

function makeProvider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: "x",
    name: "x",
    type: "social",
    displayName: "X",
    capabilities: ["publish"],
    isActive: true,
    ...overrides,
  };
}

/** The accessible name of the provider card's connect button, as the catalog writes it. */
function connectButtonName(provider: Provider): string {
  return CHANNELS.providersGrid.connectAria.replace("{name}", provider.displayName);
}

/** The accessible name of the connect dialog of a provider, its title in the catalog. */
function dialogName(provider: Provider): string {
  return CHANNELS.connect.title.replace("{provider}", provider.displayName);
}

function serveChannelsPage(provider: Provider): void {
  server.use(
    http.get(`${PROXY}/projects/:projectId/channels`, () =>
      HttpResponse.json({ ok: true, data: [] })
    ),
    http.get(`${PROXY}/providers`, () =>
      HttpResponse.json({ ok: true, providers: [provider], total: 1 })
    )
  );
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IntlTestProvider>
        <ProjectProvider initialAccountId={ACCOUNT_ID} initialProjectId={PROJECT_ID}>
          <ChannelsPage />
        </ProjectProvider>
      </IntlTestProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("ChannelsPage connect dialog", () => {
  let provider: Provider;

  beforeEach(() => {
    provider = makeProvider();
    serveChannelsPage(provider);
  });

  it("shows no connect dialog while no provider is being connected", async () => {
    renderPage();

    await screen.findByRole("button", { name: connectButtonName(provider) });

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("opens the dialog of the provider chosen, and closes it when the connection is cancelled", async () => {
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: connectButtonName(provider) }));

    expect(screen.getByRole("dialog", { name: dialogName(provider) })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: CHANNELS.connect.cancelAria }));

    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
