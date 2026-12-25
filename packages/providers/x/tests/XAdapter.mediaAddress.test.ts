/**
 * @file XAdapter.mediaAddress.test.ts
 * @description A post whose media address points inside the network: XAdapter sends nothing to it,
 *   publishes nothing and answers as for any download that fails.
 * @layer infrastructure
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";

const { uploadMedia, tweet } = vi.hoisted(() => ({
  uploadMedia: vi.fn(async () => "1"),
  tweet: vi.fn(async () => ({ data: { id: "2", text: "text" } })),
}));

vi.mock("twitter-api-v2", () => ({
  TwitterApi: class {
    v1 = { uploadMedia };
    v2 = { tweet };
  },
}));

import { XAdapter } from "../src/XAdapter.js";
import { MOCK_CREDENTIALS } from "./XAdapter.test-helpers.js";

describe("XAdapter, a media address inside the network", () => {
  let server: InternalServer;

  beforeAll(async () => {
    server = await startInternalServer();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await server.close();
  });

  it("answers NETWORK, and neither the address nor the Platform receives anything", async () => {
    const result = await new XAdapter().publish(
      {
        channelId: "channel-1",
        dedupeKey: "key-1",
        post: { body: "text", media: [{ type: "image", url: `${server.url}/photo.png` }] },
      },
      MOCK_CREDENTIALS
    );

    expect(result).toEqual({ ok: false, error: "NETWORK" });
    expect(server.received).toEqual([]);
    expect([uploadMedia.mock.calls, tweet.mock.calls]).toEqual([[], []]);
  });
});
