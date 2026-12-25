/**
 * @file mediaDownload.test.ts
 * @description The download of a media file by the address a Member gave: what it returns, what it
 *   says of an answer that is not a success, and that an address inside the network is refused.
 * @layer infrastructure
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { HTTP_ERRORS } from "@shared/types";
import { downloadMedia } from "../src/index.js";
import { startInternalServer, type InternalServer } from "../src/test-utils/internalServer.js";

const MEDIA_URL = "https://media.example.com/photo.png";

describe("downloadMedia", () => {
  let server: InternalServer;

  beforeAll(async () => {
    server = await startInternalServer();
  });

  beforeEach(() => {
    server.received.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await server.close();
  });

  it("returns the bytes and the content type of the media", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("bytes", { headers: { "Content-Type": "image/png" } })
    );

    const media = await downloadMedia(MEDIA_URL);

    expect(media).toMatchObject({ ok: true, value: { contentType: "image/png" } });
    expect(media.ok && Buffer.from(media.value.data).toString()).toBe("bytes");
  });

  it("returns the status when the answer is not a success", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(null, { status: 404, statusText: "Not Found" })
    );

    const media = await downloadMedia(MEDIA_URL);

    expect(media).toEqual({ ok: false, error: { status: 404, statusText: "Not Found" } });
  });

  it("refuses an address inside the network, and nothing reaches it", async () => {
    await expect(downloadMedia(`${server.url}/photo.png`)).rejects.toMatchObject({
      code: HTTP_ERRORS.EGRESS_DESTINATION_REFUSED.code,
    });
    expect(server.received).toEqual([]);
  });
});
