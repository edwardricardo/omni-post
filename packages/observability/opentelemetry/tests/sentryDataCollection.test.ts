/**
 * @file sentryDataCollection.test.ts
 * @description Pins what the list of `sentryDataCollection.ts` turns off. The type of
 *              `Sentry.init` holds that every category is decided; this suite holds that the ones
 *              that carry a person's data, or the content of a request, of a query, of a job or of an
 *              AI conversation, are decided as "no". It also holds that `next dev` can load the list:
 *              its bundler reads the source, and resolves no `.js` specifier to a `.ts` file.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import manifest from "../package.json" with { type: "json" };
import { SENSITIVE_QUERY_PARAMETERS, SENTRY_DATA_COLLECTION } from "../src/sentryDataCollection.js";

describe("the module of the list, as a portal loads it", () => {
  it("names in development a source file that exists and imports nothing", () => {
    const target = manifest.exports["./sentryDataCollection.js"].development;

    const source = readFileSync(new URL(`../${target}`, import.meta.url), "utf8");

    expect(source).toContain("export const SENTRY_DATA_COLLECTION");
    expect(source).not.toMatch(/^\s*import\b|\bimport\(|\bfrom\s*["']/m);
  });
});

describe("SENTRY_DATA_COLLECTION", () => {
  it("collects no content and nothing of a person", () => {
    expect(SENTRY_DATA_COLLECTION).toMatchObject({
      userInfo: false,
      cookies: false,
      httpBodies: [],
      graphQL: { document: false, variables: false },
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    });
  });

  it("sends no value of a parameter the telemetry redacts", () => {
    expect(SENTRY_DATA_COLLECTION.urlQueryParams).toEqual({
      deny: [...SENSITIVE_QUERY_PARAMETERS],
    });
  });

  it.each(["request", "response"] as const)(
    "names the %s headers that may leave, and none that identifies or authorizes",
    (direction) => {
      const { allow } = SENTRY_DATA_COLLECTION.httpHeaders[direction];

      expect(allow.length).toBeGreaterThan(0);
      expect(
        allow.filter((name) => /auth|cookie|token|key|forwarded|ip|referer/.test(name))
      ).toEqual([]);
    }
  );
});
