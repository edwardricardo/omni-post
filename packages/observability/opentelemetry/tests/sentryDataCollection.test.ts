/**
 * @file sentryDataCollection.test.ts
 * @description Pins what the list of `sentryDataCollection.ts` turns off. The type of
 *              `Sentry.init` holds that every category is decided; this suite holds that the ones
 *              that carry a person's data, or the content of a request, of a query, of a job or of an
 *              AI conversation, are decided as "no".
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { SENSITIVE_QUERY_PARAMETERS } from "../src/queryRedaction.js";
import { SENTRY_DATA_COLLECTION } from "../src/sentryDataCollection.js";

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
