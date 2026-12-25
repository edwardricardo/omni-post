/**
 * @file FacebookAdapter.mediaAddress.test.ts
 * @description A post or a reel whose media address points inside the network: FacebookAdapter
 *   sends nothing to it, publishes nothing and answers as for any download that fails.
 * @layer infrastructure
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBeside,
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";
import { FacebookAdapter } from "../src/FacebookAdapter.js";

const CREDENTIALS = {
  accessToken: "fixture-token",
  pageId: "page-1",
  appId: "fixture-app",
  appSecret: "fixture-app-secret",
};

describe("FacebookAdapter, a media address inside the network", () => {
  let server: InternalServer;
  const platform = vi.fn((_request: Request) => new Response(null, { status: 500 }));

  beforeAll(async () => {
    server = await startInternalServer();
    vi.stubGlobal("fetch", fetchBeside(server, globalThis.fetch, platform));
  });

  beforeEach(() => {
    server.received.length = 0;
    platform.mockClear();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  it.each([
    ["a post with an image", "image", {}],
    ["a reel", "video", { contentType: "reel" }],
  ] as const)(
    "answers NETWORK for %s, and neither the address nor the Platform receives anything",
    async (_case, type, meta) => {
      const result = await new FacebookAdapter().publish(
        {
          channelId: "channel-1",
          dedupeKey: "key-1",
          post: { body: "text", media: [{ type, url: `${server.url}/media` }], meta },
        },
        CREDENTIALS
      );

      expect(result).toEqual({ ok: false, error: "NETWORK" });
      expect(server.received).toEqual([]);
      expect(platform).not.toHaveBeenCalled();
    }
  );
});
