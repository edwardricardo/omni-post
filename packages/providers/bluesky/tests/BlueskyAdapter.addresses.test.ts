/**
 * @file BlueskyAdapter.addresses.test.ts
 * @description An address inside the network, given as the media of a post or named by the
 *   account's own DID document as its server: BlueskyAdapter, over the installed `@atproto/api`,
 *   sends nothing to it, the session's token included, and answers as for any request that fails.
 * @layer infrastructure
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchBeside,
  startInternalServer,
  type InternalServer,
} from "@providers/shared/test-utils/internalServer.js";
import { BlueskyAdapter } from "../src/BlueskyAdapter.js";

const CREDENTIALS = { identifier: "omnipost.bsky.social", appPassword: "fixture-app-password" };
const DID = "did:plc:omnipostfixture";
const SESSION = {
  accessJwt: "fixture-access-token",
  refreshJwt: "fixture-refresh-token",
  did: DID,
  handle: CREDENTIALS.identifier,
};

describe("BlueskyAdapter, an address inside the network", () => {
  let server: InternalServer;
  /** What the sign-in answers. */
  let session: Record<string, unknown>;
  /** The address of each request that went anywhere but the internal server. */
  const sentElsewhere: string[] = [];

  beforeAll(async () => {
    server = await startInternalServer();
    vi.stubGlobal(
      "fetch",
      fetchBeside(server, globalThis.fetch, (request) => {
        sentElsewhere.push(request.url);
        return Response.json(session);
      })
    );
  });

  beforeEach(() => {
    server.received.length = 0;
    sentElsewhere.length = 0;
    session = SESSION;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await server.close();
  });

  const SIGN_IN = "https://bsky.social/xrpc/com.atproto.server.createSession";

  it("answers NETWORK when the media address is internal, and only the sign-in is sent", async () => {
    const result = await new BlueskyAdapter().publish(
      {
        channelId: "channel-1",
        dedupeKey: "key-1",
        post: { body: "text", media: [{ type: "image", url: `${server.url}/photo.png` }] },
      },
      CREDENTIALS
    );

    expect(result).toEqual({ ok: false, error: "NETWORK" });
    expect(server.received).toEqual([]);
    expect(sentElsewhere).toEqual([SIGN_IN]);
  });

  it("answers NETWORK when the account's document names an internal server, and no token is sent there", async () => {
    session = {
      ...SESSION,
      didDoc: {
        id: DID,
        service: [
          { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: server.url },
        ],
      },
    };

    const result = await new BlueskyAdapter().publish(
      { channelId: "channel-1", dedupeKey: "key-1", post: { body: "text" } },
      CREDENTIALS
    );

    expect(result).toEqual({ ok: false, error: "NETWORK" });
    expect(server.received).toEqual([]);
    expect(sentElsewhere).toEqual([SIGN_IN]);
  });
});
