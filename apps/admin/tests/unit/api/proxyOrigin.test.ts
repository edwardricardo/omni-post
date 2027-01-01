/**
 * @file proxyOrigin.test.ts
 * @description Which requests the Admin portal's backend proxy attaches the administrator's
 *   session to, over the real route handlers: one that changes state only when a page of the
 *   portal sent it. Any other is refused before anything is sent to the API and before the
 *   session's cookies are read, so it renews nothing either.
 * @layer infrastructure
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import * as proxy from "@/app/api/backend/[...path]/route";

const readCookie = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({ env: { API_URL: "http://backend.test:3000" } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: readCookie, set: vi.fn() }) }));

const COOKIES: Record<string, string> = {
  "admin-session": "session-token",
  "admin-refresh": "refresh-token",
  "admin-csrf": "csrf-token",
};
const WRITES = ["POST", "PUT", "PATCH", "DELETE"] as const;
const OWN_PAGE = { origin: "https://admin.test", host: "admin.test" };

const sent = vi.fn();

beforeEach(() => {
  readCookie.mockReset().mockImplementation((name: string) => ({ name, value: COOKIES[name] }));
  sent.mockReset().mockImplementation(async () => Response.json({ ok: true }));
  vi.stubGlobal("fetch", sent);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function send(method: "GET" | (typeof WRITES)[number], headers: Record<string, string>) {
  const request = new NextRequest("https://admin.test/api/backend/admin/users/u1", {
    method,
    headers,
  });
  return proxy[method](request, { params: Promise.resolve({ path: ["admin", "users", "u1"] }) });
}

describe.each(WRITES)("the backend proxy on %s", (method) => {
  it.each([
    ["another site's page", { origin: "https://other.test", host: "admin.test" }],
    ["a page with an opaque origin", { origin: "null", host: "admin.test" }],
    ["a request that names no origin", { host: "admin.test" }],
  ])("refuses %s with 403, sends nothing and reads no cookie", async (_what, headers) => {
    const answer = await send(method, headers);

    expect(answer.status).toBe(403);
    expect(sent).not.toHaveBeenCalled();
    expect(readCookie).not.toHaveBeenCalled();
  });

  it("sends the request of a page of the portal with the session's credentials", async () => {
    const answer = await send(method, OWN_PAGE);

    expect(answer.status).toBe(200);
    const headers = new Headers(sent.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer session-token");
    expect(headers.get("x-csrf-token")).toBe("csrf-token");
  });
});

describe("the backend proxy on GET", () => {
  it("sends a read that names no origin, as a browser sends one", async () => {
    const answer = await send("GET", { host: "admin.test" });

    expect(answer.status).toBe(200);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
