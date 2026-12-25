/**
 * @file SnapchatAdapter.mediaAddress.test.ts
 * @description A post whose media address points inside the network: SnapchatAdapter sends nothing
 *   to it, publishes nothing and answers as for any download that fails.
 * @layer infrastructure
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBeside,
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";
import { SnapchatAdapter } from "../src/SnapchatAdapter.js";

const CREDENTIALS = {
  clientId: "fixture-client",
  clientSecret: "fixture-client-secret",
  accessToken: "fixture-token",
  refreshToken: "fixture-refresh",
  organizationId: "organization-1",
};

describe("SnapchatAdapter, a media address inside the network", () => {
  let server: InternalServer;
  const platform = vi.fn((_request: Request) => new Response(null, { status: 500 }));

  beforeAll(async () => {
    server = await startInternalServer();
    vi.stubGlobal("fetch", fetchBeside(server, globalThis.fetch, platform));
  });

  beforeEach(() => {
    platform.mockClear();
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  it("answers NETWORK, and neither the address nor the Platform receives anything", async () => {
    const result = await new SnapchatAdapter().publish(
      {
        channelId: "channel-1",
        dedupeKey: "key-1",
        post: { body: "text", media: [{ type: "image", url: `${server.url}/photo.png` }] },
      },
      CREDENTIALS
    );

    expect(result).toEqual({ ok: false, error: "NETWORK" });
    expect(server.received).toEqual([]);
    expect(platform).not.toHaveBeenCalled();
  });
});
