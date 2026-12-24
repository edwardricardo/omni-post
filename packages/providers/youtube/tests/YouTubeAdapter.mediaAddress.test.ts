/**
 * @file YouTubeAdapter.mediaAddress.test.ts
 * @description A video, a Short or a thumbnail whose address points inside the network: nothing is
 *   sent to it, YouTube receives nothing of it, and the answer is the one of any download that
 *   fails. Google's own clients are doubles.
 * @layer infrastructure
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBeside,
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";

const { insert, setThumbnail } = vi.hoisted(() => ({
  insert: vi.fn(async () => ({ data: { id: "video-1" } })),
  setThumbnail: vi.fn(async () => ({ data: {} })),
}));

vi.mock("google-auth-library", () => ({
  OAuth2Client: class {
    setCredentials(): void {}
    async refreshAccessToken() {
      return { credentials: { access_token: "fixture-token" } };
    }
  },
}));
vi.mock("@googleapis/youtube", () => ({
  youtube: () => ({ videos: { insert }, thumbnails: { set: setThumbnail } }),
  youtube_v3: {},
}));
vi.mock("@googleapis/youtubeanalytics", () => ({
  youtubeAnalytics: () => ({}),
  youtubeAnalytics_v2: {},
}));

import { HTTP_ERRORS } from "@shared/types";
import { YouTubeApiClient } from "../src/apiClient.js";
import { YouTubeAdapter } from "../src/YouTubeAdapter.js";

const CREDENTIALS = {
  clientId: "fixture-client",
  clientSecret: "fixture-client-secret",
  refreshToken: "fixture-refresh",
  channelId: "youtube-channel-1",
};

describe("YouTube, a media address inside the network", () => {
  let server: InternalServer;

  function publish(media: { type: "image" | "video"; url: string }[], contentType?: string) {
    return new YouTubeAdapter().publish(
      {
        channelId: "channel-1",
        dedupeKey: "key-1",
        post: { body: "text", media, meta: contentType === undefined ? {} : { contentType } },
      },
      CREDENTIALS
    );
  }

  beforeAll(async () => {
    server = await startInternalServer();
    vi.stubGlobal(
      "fetch",
      fetchBeside(server, globalThis.fetch, () => new Response("video"))
    );
  });

  beforeEach(() => {
    server.received.length = 0;
    vi.clearAllMocks();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  it.each([
    ["a video", undefined],
    ["a Short", "short"],
  ])("answers NETWORK for %s, and nothing is sent", async (_case, contentType) => {
    const result = await publish([{ type: "video", url: `${server.url}/clip.mp4` }], contentType);

    expect(result).toEqual({ ok: false, error: "NETWORK" });
    expect(server.received).toEqual([]);
    expect(insert).not.toHaveBeenCalled();
  });

  it("publishes a Short without its thumbnail when the thumbnail's address is internal", async () => {
    const result = await publish(
      [
        { type: "video", url: "https://media.example.com/clip.mp4" },
        { type: "image", url: `${server.url}/thumbnail.png` },
      ],
      "short"
    );

    expect(result).toMatchObject({ ok: true, value: { providerPostId: "video-1" } });
    expect(server.received).toEqual([]);
    expect(setThumbnail).not.toHaveBeenCalled();
  });

  it("rejects the thumbnail of a video when its address is internal, and nothing is sent", async () => {
    const upload = new YouTubeApiClient(CREDENTIALS).uploadThumbnail(
      "video-1",
      `${server.url}/thumbnail.png`
    );

    await expect(upload).rejects.toMatchObject({
      code: HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code,
    });
    expect(server.received).toEqual([]);
    expect(setThumbnail).not.toHaveBeenCalled();
  });
});
