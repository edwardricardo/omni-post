/**
 * @file authLogout.test.ts
 * @description Proves that the admin sign-out route ends the session of the refresh cookie in the
 *              API, also once the 15-minute session cookie is gone, and always clears the cookies
 *              and sends the browser to the sign-in of its locale and nowhere else; and that a
 *              request another site sends ends and clears nothing. `fetch` stands in for the API;
 *              the cookies and the inbound headers are stand-ins.
 * @layer infrastructure
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { POST } from "@/app/api/auth/logout/route";
import { ADMIN_TOKENS, answerWith, jsonAnswer, onlyCall, sentBody } from "../auth/apiStandIns";

const session = vi.hoisted(() => ({
  clearAuthCookies: vi.fn(),
  cookies: new Map<string, string>(),
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "198.51.100.4" }),
  cookies: async () => ({
    get: (name: string) => {
      const value = session.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

vi.mock("@/lib/auth/sessionCookie", () => ({
  REFRESH_COOKIE_NAME: "admin-refresh",
  clearAuthCookies: session.clearAuthCookies,
}));

const SAME_ORIGIN = { origin: "https://admin.test", host: "admin.test" };

/** The submission of the sign-out form, by a page of the app unless the headers say otherwise. */
function submission(
  fields: Record<string, string> = { locale: "es" },
  headers: Record<string, string> = SAME_ORIGIN
): NextRequest {
  return new NextRequest("https://admin.test/api/auth/logout", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

beforeEach(() => {
  session.clearAuthCookies.mockReset();
  session.cookies.clear();
  session.cookies.set("admin-refresh", ADMIN_TOKENS.refreshToken);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/auth/logout", () => {
  it("ends the session of the refresh cookie with no session cookie, clears the cookies and goes to the sign-in of the locale", async () => {
    const fetchStub = answerWith(jsonAnswer(200, { ok: true, data: {} }));

    const response = await POST(submission());

    expect(onlyCall(fetchStub).url.pathname).toBe("/admin/auth/logout");
    expect(sentBody(fetchStub)).toEqual({ refreshToken: ADMIN_TOKENS.refreshToken });
    expect(session.clearAuthCookies).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/es/login");
  });

  it.each([
    ["the API refuses it", async () => jsonAnswer(500, { ok: false, error: "INTERNAL_ERROR" })],
    [
      "the request never reaches the API",
      async () => Promise.reject(new TypeError("fetch failed")),
    ],
  ])(
    "still clears the cookies and goes to the sign-in when %s",
    async (_case: string, answer: () => Promise<Response>) => {
      answerWith(answer);

      const response = await POST(submission());

      expect(session.clearAuthCookies).toHaveBeenCalledTimes(1);
      expect(response.headers.get("location")).toBe("/es/login");
    }
  );

  it("asks the API for nothing without a refresh cookie, and still clears the others", async () => {
    const fetchStub = answerWith(jsonAnswer(200, { ok: true }));
    session.cookies.clear();

    const response = await POST(submission());

    expect(fetchStub).not.toHaveBeenCalled();
    expect(session.clearAuthCookies).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(303);
  });

  it.each([
    ["no locale", {}],
    ["a value that is not a locale", { locale: "//evil.example" }],
  ])(
    "goes to the sign-in of the default locale with %s",
    async (_case: string, fields: Record<string, string>) => {
      answerWith(jsonAnswer(200, { ok: true, data: {} }));

      const response = await POST(submission(fields));

      expect(response.headers.get("location")).toBe("/en/login");
    }
  );

  it.each([
    ["another site's page", { origin: "https://evil.example", host: "admin.test" }],
    ["a page with an opaque origin", { origin: "null", host: "admin.test" }],
    ["a request that names no origin", { host: "admin.test" }],
  ])(
    "refuses %s with 403, ends nothing and clears nothing",
    async (_case: string, headers: Record<string, string>) => {
      const fetchStub = answerWith(jsonAnswer(200, { ok: true }));

      const response = await POST(submission({ locale: "es" }, headers));

      expect(response.status).toBe(403);
      expect(fetchStub).not.toHaveBeenCalled();
      expect(session.clearAuthCookies).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["a reverse proxy forwards", "admin.test"],
    ["the first of two proxies forwards", "admin.test, internal:3100"],
  ])("reads the host %s", async (_case: string, forwarded: string) => {
    answerWith(jsonAnswer(200, { ok: true, data: {} }));

    const response = await POST(
      submission(
        { locale: "es" },
        { origin: "https://admin.test", "x-forwarded-host": forwarded, host: "10.0.0.5:3100" }
      )
    );

    expect(response.status).toBe(303);
  });
});
