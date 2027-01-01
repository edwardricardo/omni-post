/**
 * @file addressRefusalPages.test.tsx
 * @description What a page of the portal shows when the API refuses the administrator's address:
 *   the message of that refusal in the reader's own language, in place of the page of every read
 *   the dashboard makes and on the password reset a signed-out administrator confirms, and never
 *   the general text of a missing permission. The pages and their hooks run whole; `fetch` stands
 *   in for the API, and next-intl's navigation and the current user are stand-ins.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import type { AnchorHTMLAttributes, ComponentType } from "react";

import enMessages from "@/messages/en.json";
import esMessages from "@/messages/es.json";

vi.mock("@/i18n/navigation", () => ({
  Link: ({ children, href, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("token=fixture-reset-token"),
}));
vi.mock("@/providers/AuthProvider", () => ({
  useCurrentUser: () => ({
    isSuperAdmin: true,
    userRole: "SUPER_ADMIN",
    permissionsLoaded: true,
    hasPermission: () => true,
  }),
}));

type Page = () => Promise<{ default: ComponentType }>;

/**
 * The pages of the dashboard whose content is a read of the API. The analytics page is not among
 * them: its hook hands the page an error without the refusal's code.
 */
const READING_PAGES: ReadonlyArray<readonly [string, Page]> = [
  ["the dashboard", () => import("@/app/[locale]/(dashboard)/page")],
  ["compliance", () => import("@/app/[locale]/(dashboard)/compliance/page")],
  ["gateway switches", () => import("@/app/[locale]/(dashboard)/billing/gateway-switches/page")],
  ["logs", () => import("@/app/[locale]/(dashboard)/logs/page")],
  ["outbox", () => import("@/app/[locale]/(dashboard)/outbox/page")],
  ["pricing", () => import("@/app/[locale]/(dashboard)/pricing/page")],
  ["security", () => import("@/app/[locale]/(dashboard)/security/page")],
  ["secrets", () => import("@/app/[locale]/(dashboard)/security/secrets/page")],
  ["settings", () => import("@/app/[locale]/(dashboard)/settings/page")],
  ["subscriptions", () => import("@/app/[locale]/(dashboard)/subscriptions/page")],
  ["users", () => import("@/app/[locale]/(dashboard)/users/page")],
];

/** How long a page may take to show its refusal: some reads are tried again first. */
const RETRIED_READ = { timeout: 8_000 };

/** The code of the refusal every request of a case gets. */
let code: string;

beforeEach(() => {
  code = "IP_NOT_ALLOWED";
  vi.stubGlobal("fetch", async () =>
    Response.json({ ok: false, error: { code, message: "the API's own text" } }, { status: 403 })
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe.each([
  { locale: "en", messages: enMessages },
  { locale: "es", messages: esMessages },
])("an address the API refuses, in $locale", ({ locale, messages }) => {
  async function show(load: Page): Promise<void> {
    const { default: Content } = await load();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale={locale} messages={messages} timeZone="UTC">
          <Content />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  }

  it.each(READING_PAGES)("is what %s says", { timeout: 15_000 }, async (_page, load) => {
    await show(load);

    const alert = await screen.findByRole("alert", undefined, RETRIED_READ);
    expect(alert).toHaveTextContent(messages.adminAuthErrors.ipNotAllowed);
    expect(alert).not.toHaveTextContent(messages.errors.permissionDeniedDescription);
  });

  it("is what the confirmation of a password reset says", async () => {
    const user = userEvent.setup();
    const t = messages.security.changePassword;
    await show(() => import("@/app/[locale]/reset-password/page"));

    await user.type(screen.getByLabelText(t.newPassword), "Fixture-Reset-Pw-3x!");
    await user.type(screen.getByLabelText(t.confirmPassword), "Fixture-Reset-Pw-3x!");
    await user.click(screen.getByRole("button", { name: messages.resetPassword.submit }));

    expect(await screen.findByRole("alert", undefined, RETRIED_READ)).toHaveTextContent(
      messages.adminAuthErrors.ipNotAllowed
    );
  });

  it("is not what a missing permission says", { timeout: 15_000 }, async () => {
    code = "PERMISSION_DENIED";
    await show(() => import("@/app/[locale]/(dashboard)/logs/page"));

    const alert = await screen.findByRole("alert", undefined, RETRIED_READ);
    expect(alert).toHaveTextContent(messages.errors.permissionDeniedDescription);
    expect(alert).not.toHaveTextContent(messages.adminAuthErrors.ipNotAllowed);
  });
});
