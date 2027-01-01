/**
 * @file route.origin.test.ts
 * @description Which requests the Client portal's backend proxy attaches the Member's session to,
 *   over the real route handlers: one that changes state only when a page of the portal sent it.
 *   Any other is refused before anything is sent to the API and before the session's cookies are
 *   read, so it renews and signs out nothing either.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/lib/env", () => ({ env: { API_URL: "http://backend.test:3000" } }));

const cookieStore = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => cookieStore }));

const sent = vi.fn();
vi.stubGlobal("fetch", sent);

import * as proxy from "./route";

const WRITES = ["POST", "PUT", "PATCH", "DELETE"] as const;
const OWN_PAGE = { origin: "https://app.test", host: "app.test" };

beforeEach(() => {
  vi.clearAllMocks();
  cookieStore.get.mockImplementation((name: string) => ({ name, value: "session-token" }));
  sent.mockImplementation(async () => Response.json({ ok: true }));
});

function send(
  method: "GET" | (typeof WRITES)[number],
  headers: Record<string, string>,
  path = ["posts", "p1"]
) {
  const request = new NextRequest(`https://app.test/api/backend/${path.join("/")}`, {
    method,
    headers,
  });
  return proxy[method](request, { params: Promise.resolve({ path }) });
}

describe.each(WRITES)("the backend proxy on %s", (method) => {
  it.each([
    ["another site's page", { origin: "https://other.test", host: "app.test" }],
    ["a page with an opaque origin", { origin: "null", host: "app.test" }],
    ["a request that names no origin", { host: "app.test" }],
  ])("refuses %s with 403, sends nothing and touches no cookie", async (_what, headers) => {
    const answer = await send(method, headers);

    expect(answer.status).toBe(403);
    expect(sent).not.toHaveBeenCalled();
    expect(cookieStore.get).not.toHaveBeenCalled();
  });

  it("sends the request of a page of the portal with the session's token", async () => {
    const answer = await send(method, OWN_PAGE);

    expect(answer.status).toBe(200);
    expect(new Headers(sent.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
      "Bearer session-token"
    );
  });
});

describe("the backend proxy and another site's page", () => {
  it("signs no Member out for it", async () => {
    const answer = await send("POST", { origin: "https://other.test", host: "app.test" }, [
      "customer",
      "auth",
      "logout",
    ]);

    expect(answer.status).toBe(403);
    expect(cookieStore.delete).not.toHaveBeenCalled();
  });

  it("sends a read that names no origin, as a browser sends one", async () => {
    const answer = await send("GET", { host: "app.test" });

    expect(answer.status).toBe(200);
    expect(sent).toHaveBeenCalledTimes(1);
  });
});
