/**
 * @file requestOrigin.test.ts
 * @description Unit tests of what the portals' proxies ask of a request before they attach the
 *   session's credentials to it: that a request that changes state was sent by a page of the
 *   portal it is addressed to.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { changesState, isForeignWrite, isSameOrigin } from "@shared/types";

const OWN = { origin: "https://portal.test", host: "portal.test" };

const FOREIGN: ReadonlyArray<readonly [string, Record<string, string>]> = [
  ["another site's page", { origin: "https://other.test", host: "portal.test" }],
  ["a page of another port", { origin: "https://portal.test:8443", host: "portal.test" }],
  ["a page of a subdomain", { origin: "https://a.portal.test", host: "portal.test" }],
  [
    "a site whose name starts as the portal's does",
    { origin: "https://portal.test.other", host: "portal.test" },
  ],
  ["a page with an opaque origin", { origin: "null", host: "portal.test" }],
  ["a request that names no origin", { host: "portal.test" }],
  ["an origin that is not a URL", { origin: "portal.test", host: "portal.test" }],
  [
    "a page of the inner host when a proxy names the public one",
    { origin: "https://inner.test", host: "inner.test", "x-forwarded-host": "portal.test" },
  ],
];

describe("isSameOrigin", () => {
  it.each([
    ["the host it is addressed to", OWN],
    ["the host with its port", { origin: "http://portal.test:3100", host: "portal.test:3100" }],
    [
      "the public host a proxy names",
      { ...OWN, host: "inner:3100", "x-forwarded-host": "portal.test" },
    ],
    [
      "the public host the first of two proxies names",
      { ...OWN, host: "inner:3100", "x-forwarded-host": "portal.test, inner:3100" },
    ],
  ])("returns true for a page of %s", (_what, headers) => {
    expect(isSameOrigin(new Headers(headers))).toBe(true);
  });

  it.each(FOREIGN)("returns false for %s", (_what, headers) => {
    expect(isSameOrigin(new Headers(headers))).toBe(false);
  });
});

describe("changesState", () => {
  it.each(["GET", "HEAD", "OPTIONS"])("returns false for %s", (method) => {
    expect(changesState(method)).toBe(false);
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "PROPFIND"])("returns true for %s", (method) => {
    expect(changesState(method)).toBe(true);
  });
});

describe("isForeignWrite", () => {
  it.each(FOREIGN)("refuses a write from %s and lets its read through", (_what, headers) => {
    const from = new Headers(headers);

    expect(isForeignWrite({ method: "POST", headers: from })).toBe(true);
    expect(isForeignWrite({ method: "GET", headers: from })).toBe(false);
  });

  it("lets a write of the portal's own page through", () => {
    expect(isForeignWrite({ method: "DELETE", headers: new Headers(OWN) })).toBe(false);
  });
});
