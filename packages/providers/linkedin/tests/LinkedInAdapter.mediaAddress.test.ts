/**
 * @file LinkedInAdapter.mediaAddress.test.ts
 * @description An address inside the network, given as the media of a post or named by LinkedIn's
 *   answer as the place of the upload: LinkedInAdapter sends nothing to it, the access token
 *   included, creates no post and answers as for any transfer that fails.
 * @layer infrastructure
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBeside,
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";
import { LinkedInAdapter } from "../src/LinkedInAdapter.js";

const CREDENTIALS = {
  accessToken: "fixture-token",
  refreshToken: "fixture-refresh",
  personUrn: "urn:li:person:1",
};

const PUBLIC_MEDIA = "https://media.example.com";

describe("LinkedInAdapter, an address inside the network", () => {
  let server: InternalServer;
  /** The path of each request that went to LinkedIn. */
  const sentToLinkedIn: string[] = [];

  /** LinkedIn's answers, which name the internal server as the place of every upload. */
  function answer(request: Request): Response {
    if (request.url.startsWith(PUBLIC_MEDIA)) return new Response("media");
    const { pathname } = new URL(request.url);
    sentToLinkedIn.push(pathname);
    const uploadUrl = `${server.url}/upload`;
    const urn = "urn:li:media:1";
    return Response.json({
      value: {
        uploadUrl,
        uploadInstructions: [{ uploadUrl, firstByte: 0, lastByte: 4 }],
        image: urn,
        video: urn,
        document: urn,
      },
    });
  }

  function publish(type: "image" | "video", url: string) {
    return new LinkedInAdapter().publish(
      {
        channelId: "channel-1",
        dedupeKey: "key-1",
        post: { body: "text", media: [{ type, url }] },
      },
      CREDENTIALS
    );
  }

  beforeAll(async () => {
    server = await startInternalServer();
    vi.stubGlobal("fetch", fetchBeside(server, globalThis.fetch, answer));
  });

  beforeEach(() => {
    server.received.length = 0;
    sentToLinkedIn.length = 0;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  it.each([
    ["an image", "image", "/photo.png"],
    ["a video", "video", "/clip.mp4"],
    ["a document", "image", "/deck.pdf"],
  ] as const)(
    "answers NETWORK when the address of %s is internal, and nothing is sent",
    async (_case, type, path) => {
      const result = await publish(type, `${server.url}${path}`);

      expect(result).toEqual({ ok: false, error: "NETWORK" });
      expect(server.received).toEqual([]);
      expect(sentToLinkedIn).toEqual([]);
    }
  );

  it.each([
    ["an image", "image", "/photo.png", "/rest/images"],
    ["a video", "video", "/clip.mp4", "/rest/videos"],
    ["a document", "image", "/deck.pdf", "/rest/documents"],
  ] as const)(
    "answers NETWORK when LinkedIn names an internal place to upload %s, and no token is sent there",
    async (_case, type, path, initialization) => {
      const result = await publish(type, `${PUBLIC_MEDIA}${path}`);

      expect(result).toEqual({ ok: false, error: "NETWORK" });
      expect(server.received).toEqual([]);
      expect(sentToLinkedIn).toEqual([initialization]);
    }
  );
});
