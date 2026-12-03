/**
 * @file page.test.tsx
 * @description Component tests of the integrations settings page: it shows its heading, and it
 *              requests the webhook configurations of the active project that `ProjectProvider`
 *              holds. The backend is served by MSW v2.
 * @layer infrastructure
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { ProjectProvider } from "@/providers/ProjectProvider";
import { server } from "@/tests/mocks/server";
import { IntlTestProvider, TEST_CATALOGS } from "@/tests/intl-test-utils";
import IntegrationsPage from "./page";

const PROXY = "/api/backend";
const SETTINGS = TEST_CATALOGS.es.settings;

/** The account and project `ProjectProvider` holds as active. */
interface ActiveProject {
  accountId: string;
  projectId: string;
}

function makeActiveProject(overrides: Partial<ActiveProject> = {}): ActiveProject {
  return {
    accountId: "7b1d5c1e-3f0a-4c58-9d2e-1a6f0e4b8c11",
    projectId: "0c9e2f4a-6b7d-4e1f-8a3b-5d2c7e9f1a04",
    ...overrides,
  };
}

/** The `projectId` query parameter of each configurations request the page sent. */
let requestedProjectIds: Array<string | null> = [];

function serveConfigurations(): void {
  server.use(
    http.get(`${PROXY}/external-notifications`, ({ request }) => {
      requestedProjectIds.push(new URL(request.url).searchParams.get("projectId"));
      return HttpResponse.json({ ok: true, data: [] });
    })
  );
}

/**
 * Serves what `ProjectProvider` reads to resolve the active project by itself: the signed-in
 * customer, who names the account, and that account's projects.
 */
function serveSession(active: ActiveProject): void {
  server.use(
    http.get(`${PROXY}/auth/customer/me`, () =>
      HttpResponse.json({
        ok: true,
        data: {
          user: {
            id: "5e8a1c3d-2b4f-4a6e-9c0d-7f1b3e5a9d02",
            email: "owner@example.com",
            name: "Owner",
            accountId: active.accountId,
          },
        },
      })
    ),
    http.get(`${PROXY}/accounts/:accountId/projects`, () =>
      HttpResponse.json({
        ok: true,
        value: [{ id: active.projectId, name: "Project", accountId: active.accountId }],
      })
    )
  );
}

function renderPage(active: ActiveProject) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IntlTestProvider>
        <ProjectProvider initialAccountId={active.accountId} initialProjectId={active.projectId}>
          <IntegrationsPage />
        </ProjectProvider>
      </IntlTestProvider>
    </QueryClientProvider>
  );
}

/** Renders the page as the dashboard layout does: the provider resolves the project itself. */
function renderPageOnColdLoad() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <IntlTestProvider>
        <ProjectProvider>
          <IntegrationsPage />
        </ProjectProvider>
      </IntlTestProvider>
    </QueryClientProvider>
  );
}

beforeAll(() => server.listen({ onUnhandledRequest: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("IntegrationsPage", () => {
  beforeEach(() => {
    requestedProjectIds = [];
    serveConfigurations();
  });

  it("requests the webhook configurations of the active project", async () => {
    const active = makeActiveProject();

    renderPage(active);

    await waitFor(() => expect(requestedProjectIds).toEqual([active.projectId]));
  });

  it("sends no request that names an empty project while the provider resolves the project", async () => {
    const active = makeActiveProject();
    localStorage.clear();
    serveSession(active);

    renderPageOnColdLoad();

    await waitFor(() => expect(requestedProjectIds).toContain(active.projectId));
    expect(requestedProjectIds).toEqual([active.projectId]);
  });

  it("shows the integrations title and subtitle from the settings catalog", async () => {
    renderPage(makeActiveProject());

    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      SETTINGS.integrations.title
    );
    expect(screen.getByText(SETTINGS.integrations.subtitle)).toBeInTheDocument();
  });
});
