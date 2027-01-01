/**
 * @file securitySettingsForm.test.tsx
 * @description What the security settings' form shows when the API refuses to save the IP
 *   allowlist: the reason in the reader's own language, with the address the API saw or the
 *   position of the entry it refused, and never the API's code or its English sentence; that after
 *   a save it shows the settings as the API stored them, which the answer does not carry; and that
 *   an administrator who may not configure the system reads the settings and is offered no change.
 *   The form, its hooks and the provider of the current user run whole; `fetch` stands in for the
 *   API.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";

import { SecuritySettingsForm } from "@/components/compliance/SecuritySettingsForm";
import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";
import { AuthProvider } from "@/providers/AuthProvider";

const ADDRESS = "203.0.113.9";
const LOCALES = [
  { locale: "en", messages: enMessages },
  { locale: "es", messages: esMessages },
] as const;

const SETTINGS = {
  require2FA: false,
  sessionTimeoutMinutes: 60,
  maxLoginAttempts: 5,
  passwordMinLength: 8,
  requireUppercase: false,
  requireSpecialChar: false,
  ipAllowlistEnabled: true,
  ipAllowlist: ["10.0.0.0/8"],
  updatedBy: null,
  updatedAt: "2026-12-01T00:00:00.000Z",
};

/** The refusal of the next save, as the API's problem body states it; undefined when it is stored. */
let refusal:
  { status: number; code: string; detail: string; params?: Record<string, unknown> } | undefined;
/** The settings the API holds. */
let stored: typeof SETTINGS;
/** What another administrator's save adds to the list at the same moment. */
const ADDED = "192.0.2.0/24";
const requests = vi.fn();
/** What the answer of a save waits for. */
let waitBeforeAnswer: Promise<void> | undefined;
/** What the signed-in administrator's role grants. */
let permissions: string[];

beforeEach(() => {
  requests.mockReset();
  waitBeforeAnswer = undefined;
  refusal = undefined;
  stored = SETTINGS;
  permissions = ["audit:read", "system:configure"];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    if (url.endsWith("/auth/permissions"))
      return Response.json({ ok: true, data: { permissions } });
    if (init?.method !== "PUT") return Response.json({ ok: true, data: stored });
    const changes = JSON.parse(String(init.body)) as Partial<typeof SETTINGS>;
    requests(url, changes);
    await waitBeforeAnswer;
    if (refusal !== undefined) return Response.json(refusal, { status: refusal.status });
    stored = { ...stored, ...changes, ipAllowlist: [...(changes.ipAllowlist ?? []), ADDED] };
    return Response.json({ ok: true });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each(LOCALES)("SecuritySettingsForm in $locale", ({ locale, messages }) => {
  const TEXTS = messages.compliance.security;

  function renderForm(): void {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale={locale} messages={messages}>
          <AuthProvider userId="admin-1" userName="Administrator" userRole="ADMIN">
            <SecuritySettingsForm />
          </AuthProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  }

  /** Renders the form, types a list over the stored one and saves it. */
  async function save(list: string): Promise<void> {
    const user = userEvent.setup();
    renderForm();
    await screen.findByRole("button", { name: messages.common.save });
    const entries = await screen.findByRole("textbox", { name: TEXTS.ipAllowlistEnabled });
    await user.clear(entries);
    await user.type(entries, list);
    await user.click(screen.getByRole("button", { name: messages.common.save }));
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(1));
  }

  it("shows the settings as the API stored them once they are saved", async () => {
    await save("198.51.100.1");

    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: TEXTS.ipAllowlistEnabled })).toHaveValue(
        `198.51.100.1\n${ADDED}`
      )
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("names the address the API saw when the list would leave it out", async () => {
    refusal = {
      status: 422,
      code: "IP_ALLOWLIST_EXCLUDES_CALLER",
      detail: "The registry's sentence",
      params: { address: ADDRESS },
    };

    await save("198.51.100.1");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(TEXTS.ipAllowlistExcludesCaller.replace("{address}", ADDRESS));
    expect(requests.mock.calls[0]?.[1]).toMatchObject({ ipAllowlist: ["198.51.100.1"] });
  });

  it("names the entry that is neither an address nor a range", async () => {
    refusal = {
      status: 422,
      code: "IP_ALLOWLIST_ENTRY_INVALID",
      detail: "The registry's sentence",
      params: { position: 2 },
    };

    await save("10.0.0.1{enter}office");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      TEXTS.ipAllowlistEntryInvalid.replace("{position}", "2")
    );
  });

  it("takes the reason of a refused save away once the list is corrected", async () => {
    refusal = {
      status: 422,
      code: "IP_ALLOWLIST_ENTRY_INVALID",
      detail: "The registry's sentence",
      params: { position: 1 },
    };
    await save("office");
    await screen.findByRole("alert");

    await userEvent.type(screen.getByRole("textbox", { name: TEXTS.ipAllowlistEnabled }), "1");

    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
  });

  it("keeps the save under way when the list is edited before its answer", async () => {
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    refusal = { status: 409, code: "SECURITY_SETTINGS_CHANGED_SINCE_READ", detail: "" };
    waitBeforeAnswer = answered;
    await save("10.0.0.1");

    await userEvent.type(screen.getByRole("textbox", { name: TEXTS.ipAllowlistEnabled }), "1");
    const during = screen.getByRole("button", { name: messages.common.save });
    expect(during).toBeDisabled();
    answer();

    expect(await screen.findByRole("alert")).toHaveTextContent(TEXTS.settingsChangedSinceRead);
    expect(requests).toHaveBeenCalledTimes(1);
  });

  it("says that the save did not complete when the refusal names no position", async () => {
    refusal = { status: 422, code: "IP_ALLOWLIST_ENTRY_INVALID", detail: "" };

    await save("office");

    expect(await screen.findByRole("alert")).toHaveTextContent(TEXTS.settingsNotSaved);
  });

  it("asks to reload when another administrator saved first", async () => {
    refusal = {
      status: 409,
      code: "SECURITY_SETTINGS_CHANGED_SINCE_READ",
      detail: "The registry's sentence",
    };

    await save("10.0.0.1");

    expect(await screen.findByRole("alert")).toHaveTextContent(TEXTS.settingsChangedSinceRead);
  });

  it.each([
    ["the permission was taken away", "PERMISSION_DENIED", TEXTS.settingsReadOnly],
    ["the address is refused", "IP_NOT_ALLOWED", messages.adminAuthErrors.ipNotAllowed],
  ])("says so when %s before the save", async (_what, code, text) => {
    refusal = { status: 403, code, detail: "The registry's sentence" };

    await save("10.0.0.1");

    expect(await screen.findByRole("alert")).toHaveTextContent(text);
  });

  it("shows the settings and offers no change to an administrator who only reads the audit log", async () => {
    permissions = ["audit:read"];
    renderForm();

    expect(await screen.findByText(TEXTS.settingsReadOnly)).toBeVisible();
    const entries = screen.getByRole("textbox", { name: TEXTS.ipAllowlistEnabled });
    expect(entries).toHaveValue(SETTINGS.ipAllowlist.join("\n"));
    const controls = [
      ...screen.getAllByRole("switch"),
      ...screen.getAllByRole("spinbutton"),
      screen.getByRole("combobox"),
      entries,
    ];
    expect(controls.filter((control) => !control.matches(":disabled"))).toEqual([]);
    expect(screen.queryByRole("button", { name: messages.common.save })).toBeNull();
  });

  it("says that the save did not complete for any other failure, and never the API's own text", async () => {
    refusal = {
      status: 500,
      code: "SECURITY_SETTINGS_WRITE_FAILED",
      detail: "The registry's sentence",
    };

    await save("10.0.0.1");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(TEXTS.settingsNotSaved);
    expect(alert).not.toHaveTextContent(/registry|SECURITY_SETTINGS/);
  });
});
