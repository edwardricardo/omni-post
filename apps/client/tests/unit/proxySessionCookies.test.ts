/**
 * @file proxySessionCookies.test.ts
 * @description What the client portal's backend proxy does with the session cookies on the routes
 *   that open, renew and end a customer session, over the real route handler: the tokens the
 *   backend answers go into the cookies and never to the browser, the refresh token goes from its
 *   cookie into the request, and a sign-out leaves neither cookie.
 * @layer infrastructure
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { http, HttpResponse } from "msw";
import { NextRequest } from "next/server";
import { server } from "../mocks/server";

const { BACKEND, jar } = vi.hoisted(() => ({
  BACKEND: "http://backend.test:3000",
  jar: new Map<string, string>(),
}));

vi.mock("@/lib/env", () => ({ env: { API_URL: BACKEND } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = jar.get(name);
      return value === undefined ? undefined : { value };
    },
    set: (name: string, value: string) => jar.set(name, value),
    delete: (name: string) => jar.delete(name),
  }),
}));

import { POST } from "../../app/api/backend/[...path]/route";

const ISSUED = {
  accessToken: "issued-access",
  refreshToken: "issued-refresh",
  user: { id: "member-1" },
  expiresAt: "2030-01-01T00:00:00.000Z",
};

/** The bodies the backend received. */
let received: unknown[] = [];

/** Makes the backend answer one route of the customer sign-in. */
function serve(route: string, data: unknown): void {
  server.use(
    http.post(`${BACKEND}/customer/auth/${route}`, async ({ request }) => {
      received.push(await request.json());
      return HttpResponse.json({ ok: true, data });
    })
  );
}

/** Sends a POST through the proxy to one route of the customer sign-in. */
function send(route: string): Promise<Response> {
  const path = ["customer", "auth", route];
  return POST(
    new NextRequest(`http://portal.test/api/backend/${path.join("/")}`, {
      method: "POST",
      // A page of the portal sends it, which the proxy asks of a request that changes state.
      headers: {
        "Content-Type": "application/json",
        origin: "http://portal.test",
        host: "portal.test",
      },
      body: "{}",
    }),
    { params: Promise.resolve({ path }) }
  );
}

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
beforeEach(() => {
  received = [];
  jar.clear();
  jar.set("customer-session", "held-access");
  jar.set("customer-refresh", "held-refresh");
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("the session cookies on the customer sign-in routes of the proxy", () => {
  it.each(["login", "register", "refresh"])(
    "keeps the tokens %s answers in the cookies and out of the body",
    async (route) => {
      serve(route, ISSUED);

      const text = await (await send(route)).text();

      expect(Object.fromEntries(jar)).toEqual({
        "customer-session": ISSUED.accessToken,
        "customer-refresh": ISSUED.refreshToken,
      });
      expect(text).toContain("member-1");
      expect(text).not.toContain(ISSUED.accessToken);
      expect(text).not.toContain(ISSUED.refreshToken);
    }
  );

  it.each(["refresh", "logout"])(
    "sends the refresh token of the cookie to the backend on %s",
    async (route) => {
      serve(route, ISSUED);

      await send(route);

      expect(received).toEqual([{ refreshToken: "held-refresh" }]);
    }
  );

  it("leaves no session cookie after a sign-out", async () => {
    serve("logout", { message: "Logged out successfully" });

    await send("logout");

    expect([...jar.keys()]).toEqual([]);
  });
});
