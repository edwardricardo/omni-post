/**
 * @file SsoSettings.test.tsx
 * @description Component test for SsoSettings: the page offers the OpenID Connect form alone, its
 *   banner follows the stored configuration, and disabling asks the OIDC endpoint.
 * @layer infrastructure
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import enMessages from "@/messages/en.json";
import { SsoSettings } from "./SsoSettings";

const messages = enMessages.settings.components;
const fetchStub = vi.fn<typeof fetch>();

/** The requests sent, as method and path. */
const requests = () =>
  fetchStub.mock.calls.map(([url, init]) => `${init?.method ?? "GET"} ${String(url)}`);

/** Renders the settings over an API that stores `configuration`. */
function renderSettings(configuration: { isActive: boolean } | null) {
  fetchStub.mockImplementation(async () => Response.json({ ok: true, data: configuration }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <SsoSettings accountId="account-1" />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

describe("SsoSettings", () => {
  beforeEach(() => {
    fetchStub.mockReset();
    vi.stubGlobal("fetch", fetchStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("shows the OpenID Connect form at once and reads its configuration alone", async () => {
    renderSettings(null);

    expect(screen.getByText(messages.oidc.providerConfig)).toBeVisible();
    expect(screen.queryByText(/saml/i)).toBeNull();
    await waitFor(() => expect(requests()).toEqual(["GET /api/backend/oidc/config"]));
    expect(screen.getByText(messages.ssoBanner.notConfigured)).toBeVisible();
  });

  it("disables OIDC when the active configuration is disabled and confirmed", async () => {
    renderSettings({ isActive: true });

    fireEvent.click(await screen.findByRole("button", { name: messages.ssoBanner.disable }));
    fireEvent.click(screen.getByRole("button", { name: messages.ssoBanner.confirmDisable }));

    await waitFor(() => expect(requests()).toContain("POST /api/backend/oidc/disable"));
  });
});
