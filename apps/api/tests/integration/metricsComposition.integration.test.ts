/**
 * @file metricsComposition.integration.test.ts
 * @description Boots the real `createApp()` and reads its HTTP metrics from the exposition the app
 *              itself serves at `GET /metrics`, so it holds what the composition does with the
 *              metrics plugin: the plugin's hooks reach a route of the app and its not-found
 *              handler. A route requested with two parameter values adds both requests to one
 *              series under its pattern; an unmatched path adds to the `unmatched` series and leaves
 *              no part of itself in the exposition; and the error body of an unmatched path carries
 *              the server's own request id as its correlation id, none of the ids the client's
 *              headers chose, and the id the app generates for a request comes from none of its
 *              headers, whatever their names. The app sends no request id on a response, so a root `onResponse`
 *              hook the file adds before `ready()` records each request's id; once it has run for a
 *              request, every root `onResponse` hook of the app has run for it too. Each case reads
 *              the series before and after its requests, since every request of the file adds to
 *              the one registry the app serves.
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { untilValue } from "@packages/vitest-shared/determinism";
import { createApp } from "../../src/index.js";
import {
  CLIENT_CHOSEN_ID,
  idGivenWhenEveryHeaderNamesOne,
  makeClientIdHeaders,
} from "../unit/helpers/clientRequestIds.js";

const REQUESTS = "api_http_requests_total";
const POST_ROUTE_PATTERN = "/posts/:id";
const UNMATCHED_LABEL = "unmatched";
/** Two values of the post route's parameter, tokens no label may carry. */
const POST_IDS = ["metrics-composition-first-post", "metrics-composition-second-post"] as const;
const POST_ID_TEXT = /metrics-composition-(first|second)-post/;
const UNMATCHED_PATH = "/metrics-composition-nowhere/unknown-segment-71?probe=query-value-71";
const UNMATCHED_PATH_TEXT = /metrics-composition-nowhere|unknown-segment-71|query-value-71/;
const CORRELATION_PATH = "/metrics-composition-correlation";
/** A random UUID, the shape of every id the server generates. */
const SERVER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** A sample line of the text exposition format: the family, the label set and the value. */
const SAMPLE_LINE = /^([a-zA-Z_:][a-zA-Z0-9_:]*)\{([^}]*)\} (\S+)$/;
/** One `name="value"` pair of a label set. */
const LABEL_PAIR = /([a-zA-Z_][a-zA-Z0-9_]*)="([^"]*)"/g;

/** One series of a family as the exposition prints it. */
interface Series {
  readonly labels: Readonly<Record<string, string>>;
  readonly value: number;
}

/** The series of `family` the exposition holds. */
function seriesOf(exposition: string, family: string): Series[] {
  return exposition.split("\n").flatMap((line) => {
    const match = SAMPLE_LINE.exec(line);
    if (match === null || match[1] !== family) return [];
    const labels = Object.fromEntries(
      Array.from((match[2] ?? "").matchAll(LABEL_PAIR), ([, name = "", value = ""]) => [
        name,
        value,
      ])
    );
    return [{ labels, value: Number(match[3]) }];
  });
}

/** The value of the series of `family` whose label set is exactly `labels`; 0 while it has none. */
function valueOf(
  exposition: string,
  family: string,
  labels: Readonly<Record<string, string>>
): number {
  const wanted = Object.entries(labels);
  const series = seriesOf(exposition, family).find(
    (candidate) =>
      Object.keys(candidate.labels).length === wanted.length &&
      wanted.every(([name, value]) => candidate.labels[name] === value)
  );
  return series?.value ?? 0;
}

/** The exposition the app serves at `GET /metrics`. */
async function expositionOf(app: FastifyInstance): Promise<string> {
  const response = await app.inject({ method: "GET", url: "/metrics" });
  assert.equal(response.statusCode, 200, "the app serves its metrics at GET /metrics");
  return response.body;
}

describe("HTTP metrics of createApp()", () => {
  let app: FastifyInstance | undefined;
  /** Each answered URL with the id of the request that asked for it. */
  const answered = new Map<string, string>();

  /** The id of the request that asked for `url`, once its `onResponse` hooks have run. */
  const requestIdOf = (url: string): Promise<string> =>
    untilValue(() => answered.get(url), {
      description: `the onResponse hooks of the request for ${url} to run`,
    });

  before(async () => {
    app = await createApp();
    app.addHook("onResponse", (request, _reply, done) => {
      answered.set(request.url, request.id);
      done();
    });
    await app.ready();
  });

  after(async () => {
    if (app) {
      await app.close();
    }
  });

  it("adds the requests of two parameter values of one route to one series under its pattern", async () => {
    assert.ok(app, "createApp() returned an app");
    const urls = POST_IDS.map((id) => `/posts/${id}`);
    const exposedBefore = await expositionOf(app);

    const statuses: number[] = [];
    for (const url of urls) {
      statuses.push((await app.inject({ method: "GET", url })).statusCode);
      await requestIdOf(url);
    }
    const exposedAfter = await expositionOf(app);

    const labels = { method: "GET", status_code: "401", route: POST_ROUTE_PATTERN };
    assert.deepEqual(statuses, [401, 401]);
    assert.equal(
      valueOf(exposedAfter, REQUESTS, labels) - valueOf(exposedBefore, REQUESTS, labels),
      2
    );
    assert.doesNotMatch(exposedAfter, POST_ID_TEXT);
  });

  it("adds an unmatched path to the unmatched series and leaves no part of the path in the exposition", async () => {
    assert.ok(app, "createApp() returned an app");
    const exposedBefore = await expositionOf(app);

    const response = await app.inject({ method: "GET", url: UNMATCHED_PATH });
    await requestIdOf(UNMATCHED_PATH);
    const exposedAfter = await expositionOf(app);

    const labels = { method: "GET", status_code: "404", route: UNMATCHED_LABEL };
    assert.equal(response.statusCode, 404);
    assert.equal(
      valueOf(exposedAfter, REQUESTS, labels) - valueOf(exposedBefore, REQUESTS, labels),
      1
    );
    assert.doesNotMatch(exposedAfter, UNMATCHED_PATH_TEXT);
  });

  it("answers an unmatched path with the server's own request id as the body's correlation id, none of the ids the client's headers chose", async () => {
    assert.ok(app, "createApp() returned an app");
    const headers = makeClientIdHeaders();

    const response = await app.inject({ method: "GET", url: CORRELATION_PATH, headers });
    const requestId = await requestIdOf(CORRELATION_PATH);

    const { correlationId } = response.json<{ correlationId: string }>();
    assert.equal(response.statusCode, 404);
    assert.equal(correlationId, requestId);
    assert.deepEqual(
      Object.values(headers).filter((value) => value === correlationId),
      []
    );
  });

  it("generates the request id itself when every header of the request, whatever its name, holds an id the client chose", () => {
    assert.ok(app, "createApp() returned an app");

    const id = idGivenWhenEveryHeaderNamesOne(app);

    assert.notEqual(id, CLIENT_CHOSEN_ID);
    assert.match(id, SERVER_ID);
  });
});
