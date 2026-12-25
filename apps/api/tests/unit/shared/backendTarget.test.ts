/**
 * @file backendTarget.test.ts
 * @description Unit tests for the address a portal's proxy sends a request to: the backend's own
 *   origin for every path, with each segment kept as one step of it.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { backendTargetUrl } from "@shared/types";

const BACKEND = "http://backend.test:3000";

describe("backendTargetUrl", () => {
  it.each([
    [["customer", "auth", "me"], "/customer/auth/me"],
    [["posts", "id with space"], "/posts/id%20with%20space"],
    [["channels", "a:b@c"], "/channels/a%3Ab%40c"],
    [["search", "a?b#c"], "/search/a%3Fb%23c"],
    [["%2F", "x"], "/%252F/x"],
  ])("keeps the segments %j as steps of the backend's path", (segments, path) => {
    expect(backendTargetUrl(segments, BACKEND)?.href).toBe(BACKEND + path);
  });

  it.each([
    [["/other.test", "x"]],
    [["//other.test", "x"]],
    [["\\other.test", "x"]],
    [["\\\\other.test"]],
    [["/other.test:6379"]],
    [["@other.test", "x"]],
    [["http://other.test"]],
    [["\t/other.test"]],
  ])("never leaves the backend for the segments %j", (segments) => {
    expect(backendTargetUrl(segments, BACKEND)?.origin).toBe(BACKEND);
  });

  it.each([[[]], [[""]], [["", "other.test"]], [["posts", ""]], [["posts", ".."]], [["."]]])(
    "names no address for the segments %j",
    (segments: string[]) => {
      expect(backendTargetUrl(segments, BACKEND)).toBeNull();
    }
  );

  it("drops a path of the configured address, as the portals configure an origin", () => {
    expect(backendTargetUrl(["posts"], `${BACKEND}/ignored`)?.href).toBe(`${BACKEND}/posts`);
  });
});
