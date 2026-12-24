/**
 * @file proxy.test.ts
 * @description Pins the admin proxy's auth gate around the locale prefix: the prefix is
 *   stripped for every locale `routing.locales` declares, so a public page (the sign-in, the
 *   required password change) stays public in each of them and a protected page redirects to the
 *   same locale's login. The routing is
 *   the real one, or a mocked one declaring a third locale. next-intl's middleware is a
 *   recording stand-in: its ESM build imports the extensionless `next/server`, which Node's
 *   resolver refuses outside Next's bundler (the reason the portal's tests also mock
 *   `@/i18n/navigation`), and the gate under test is the proxy's, not next-intl's.
 * @layer infrastructure
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const ORIGIN = "http://admin.test";
const SESSION_COOKIE = "admin-session=session-token";

const i18nMiddleware = vi.hoisted(() => ({ handledPaths: [] as string[] }));

vi.mock("next-intl/middleware", async () => {
  const { NextResponse } = await import("next/server");
  return {
    default: () => (request: NextRequest) => {
      i18nMiddleware.handledPaths.push(request.nextUrl.pathname);
      return NextResponse.next();
    },
  };
});

type Proxy = (typeof import("@/proxy"))["proxy"];

/**
 * Loads a fresh copy of the proxy, with the real routing or with one declaring `locales`.
 * The proxy builds its next-intl middleware at module load, so each routing needs its own load.
 */
async function loadProxy(locales?: readonly string[]): Promise<Proxy> {
  vi.resetModules();
  if (locales) {
    vi.doMock("@/i18n/routing", () => ({ routing: { locales, defaultLocale: "en" } }));
  }
  const { proxy } = await import("@/proxy");
  return proxy;
}

function requestTo(path: string, cookie?: string): NextRequest {
  return new NextRequest(new URL(path, ORIGIN), cookie ? { headers: { cookie } } : {});
}

beforeEach(() => {
  i18nMiddleware.handledPaths.length = 0;
});

afterEach(() => {
  vi.doUnmock("@/i18n/routing");
  vi.resetModules();
});

describe("admin proxy with the declared routing (en, es)", () => {
  it("lets an anonymous visitor reach /es/login", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/es/login"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(i18nMiddleware.handledPaths).toEqual(["/es/login"]);
  });

  it("lets an anonymous visitor reach /en/login", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/en/login"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(i18nMiddleware.handledPaths).toEqual(["/en/login"]);
  });

  it("redirects an anonymous visitor on /es/dashboard to /es/login", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/es/dashboard"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/es/login`);
  });

  it("redirects a signed-in user on /en/login to /en", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/en/login", SESSION_COOKIE));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en`);
  });

  it("redirects an anonymous visitor on the bare /es root to /es/login", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/es"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/es/login`);
  });

  it("falls back to the default locale's login for a path without a locale prefix", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/dashboard"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en/login`);
  });

  it("lets an anonymous visitor reach the required password change at /es/login/change-password", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/es/login/change-password"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(i18nMiddleware.handledPaths).toEqual(["/es/login/change-password"]);
  });

  it("lets an anonymous visitor reach the required password change without a locale prefix", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/login/change-password"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(i18nMiddleware.handledPaths).toEqual(["/login/change-password"]);
  });

  it("redirects a signed-in user on /en/login/change-password to /en", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/en/login/change-password", SESSION_COOKIE));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en`);
  });

  it("does not strip a first segment that only begins with a locale", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/esx/login"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en/login`);
  });

  it.each([
    ["a path that only begins like the sign-in", "/en/loginx"],
    ["a page under the sign-in that is not public", "/en/login/other"],
    ["the sign-in followed by an encoded separator", "/en/login%2f..%2fposts"],
    ["a page under the required password change", "/en/login/change-password/other"],
  ])("redirects an anonymous visitor on %s to /en/login", async (_case: string, path: string) => {
    const proxy = await loadProxy();

    const response = proxy(requestTo(path));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/en/login`);
    expect(i18nMiddleware.handledPaths).toEqual([]);
  });

  it("hands a signed-in user's path that only begins like the sign-in to the locale routing", async () => {
    const proxy = await loadProxy();

    const response = proxy(requestTo("/en/loginx", SESSION_COOKIE));

    expect(response.headers.get("location")).toBeNull();
    expect(i18nMiddleware.handledPaths).toEqual(["/en/loginx"]);
  });
});

describe("admin proxy with a routing that declares a third locale (fr)", () => {
  it("lets an anonymous visitor reach /fr/login", async () => {
    const proxy = await loadProxy(["en", "es", "fr"]);

    const response = proxy(requestTo("/fr/login"));

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(i18nMiddleware.handledPaths).toEqual(["/fr/login"]);
  });

  it("redirects an anonymous visitor on /fr/dashboard to /fr/login", async () => {
    const proxy = await loadProxy(["en", "es", "fr"]);

    const response = proxy(requestTo("/fr/dashboard"));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(`${ORIGIN}/fr/login`);
  });
});

describe("the paths the gate runs on", () => {
  it.each([
    [
      "the sign-out route, which must work once the session cookie has expired",
      "/api/auth/logout",
      false,
    ],
    ["the dashboard", "/en", true],
    ["a page of the dashboard", "/es/accounts", true],
  ])("decides %s by the matcher", async (_case: string, path: string, gated: boolean) => {
    const { config } = await import("@/proxy");

    expect(config.matcher.some((source) => new RegExp(`^${source}$`).test(path))).toBe(gated);
  });
});
