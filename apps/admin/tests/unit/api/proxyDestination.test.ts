/**
 * @file proxyDestination.test.ts
 * @description Where the Admin portal's backend proxy sends a request, over the real route
 *   handler: to the backend and nowhere else. No path chooses another server, and a redirection the
 *   backend answers is handed to the browser instead of being followed from the portal's network
 *   with the session's token.
 * @layer infrastructure
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const BACKEND = "http://backend.test:3000";

vi.mock("@/lib/env", () => ({ env: { API_URL: BACKEND } }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "admin-session" ? { value: "session-token" } : undefined),
  }),
}));

const sent = vi.fn();

beforeEach(() => {
  sent.mockReset().mockResolvedValue(Response.json({ ok: true }));
  vi.stubGlobal("fetch", sent);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Sends a GET through the proxy with the segments Next hands the handler, already decoded. */
async function proxied(path: string[], query = ""): Promise<Response> {
  const { GET } = await import("../../../app/api/backend/[...path]/route");
  return GET(new NextRequest(`http://portal.test/api/backend/x${query}`), {
    params: Promise.resolve({ path }),
  });
}

/** The address of the one request the proxy sent. */
function destination(): URL {
  expect(sent).toHaveBeenCalledTimes(1);
  return new URL(String(sent.mock.calls[0]?.[0]));
}

describe("the destination of the backend proxy", () => {
  it("sends the path and the query to the backend with the session's token", async () => {
    await proxied(["posts", "post 1"], "?page=2");

    expect(destination().href).toBe(`${BACKEND}/posts/post%201?page=2`);
    const headers = new Headers(sent.mock.calls[0]?.[1]?.headers);
    expect(headers.get("authorization")).toBe("Bearer session-token");
  });

  it.each([[["/other.test", "x"]], [["\\other.test", "x"]], [["@other.test"]]])(
    "sends the segments %j to the backend and to no other server",
    async (path) => {
      await proxied(path);

      expect(destination().origin).toBe(BACKEND);
    }
  );

  it.each([[["", "other.test", "x"]], [["posts", "..", "admin"]], [[]]])(
    "answers 404 and sends nothing for the segments %j",
    async (path: string[]) => {
      const answer = await proxied(path);

      expect(answer.status).toBe(404);
      expect(sent).not.toHaveBeenCalled();
    }
  );

  it("hands the browser a redirection of the backend without following it", async () => {
    sent.mockResolvedValue(
      new Response("", { status: 302, headers: { Location: "https://elsewhere.test/page" } })
    );

    const answer = await proxied(["r", "code"]);

    expect(sent.mock.calls[0]?.[1]).toMatchObject({ redirect: "manual" });
    expect(answer.status).toBe(302);
    expect(answer.headers.get("location")).toBe("https://elsewhere.test/page");
  });
});
