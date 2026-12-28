/**
 * @file metricsPlugin.composed.test.ts
 * @description The HTTP metrics of an app composed as the API's entry point composes them: every
 *   request id from `createCorrelationId`, the metrics plugin registered on the root ahead of the
 *   error and not-found handlers, the security headers, a root `onRequest` guard that answers one
 *   route before its handler runs, and the routes in a prefixed plugin of their own. Requests go
 *   through `app.inject`, but for the one a client abandons, which needs a connection to destroy; the
 *   cases read the registry the plugin records on and the lines the app
 *   logs. The env module is replaced by a double holding the values the error path and
 *   the logger read when they load, so the composition does not depend on the environment the suite
 *   runs in.
 * @layer infrastructure
 */
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { Registry, type Metric } from "prom-client";
import { until } from "@packages/vitest-shared/determinism";
import { ApiMetrics } from "../../src/metrics/apiMetrics.js";
import { metricsPlugin } from "../../src/middleware/metricsPlugin.js";
import { createCorrelationId } from "../../src/lib/errors/correlationId.js";
import { createErrorHandler, createNotFoundHandler } from "../../src/lib/errors/errorHandler.js";
import { SecurityManager } from "../../src/security/securityHeaders.js";
import { samplesOf, type Sample } from "./apiMetrics.test-helpers.js";
import {
  CLIENT_CHOSEN_ID,
  idGivenWhenEveryHeaderNamesOne,
  makeClientIdHeaders,
} from "./helpers/clientRequestIds.js";

const { envDouble } = vi.hoisted(() => ({
  envDouble: { NODE_ENV: "test", LOG_LEVEL: "silent", TRUSTED_PROXY_MODE: "socket-only" },
}));

vi.mock("../../src/config/env.js", () => ({ env: envDouble }));

const ROUTE_PATTERN = "/v1/items/:id";
const FAILING_ROUTE = "/v1/failure";
const HANDED_TO_NOT_FOUND_ROUTE = "/v1/handed-to-not-found";
const REFUSED_ROUTE_PATTERN = "/v1/refused/:id";
const HELD_ROUTE = "/v1/held";
/** A random UUID, the shape of every id the server generates. */
const SERVER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const UNMATCHED_LABEL = "unmatched";
const REQUESTS = "api_http_requests_total";
const DURATION = "api_http_request_duration_seconds";
const IN_FLIGHT = "api_http_requests_in_flight";
const ERRORS_BY_ROUTE = "api_errors_by_endpoint_total";

type LogLine = Record<string, unknown>;

/** The family the registry declares under `name`; a family it does not declare fails the case. */
function familyOf(registry: Registry, name: string): Metric {
  const family = registry.getSingleMetric(name);
  if (family === undefined) throw new Error(`the registry declares no family ${name}`);
  return family;
}

/** The duration histogram's per-series observation counts. */
async function durationCountsOf(registry: Registry): Promise<Sample[]> {
  return samplesOf(familyOf(registry, DURATION), `${DURATION}_count`);
}

/** The sum of every duration the histogram observed, in seconds. */
async function durationSumOf(registry: Registry): Promise<number> {
  const samples = await samplesOf(familyOf(registry, DURATION), `${DURATION}_sum`);
  return samples.reduce((sum, sample) => sum + sample.value, 0);
}

/** The in-flight gauge's current value. */
async function inFlightOf(registry: Registry): Promise<number> {
  const [sample] = await samplesOf(familyOf(registry, IN_FLIGHT));
  return sample?.value ?? 0;
}

/** Builds the app as the entry point composes the metrics plugin, with routes of its own. */
async function composeApp() {
  const lines: LogLine[] = [];
  const app = Fastify({
    genReqId: createCorrelationId,
    logger: {
      level: "info",
      stream: {
        write: (line: string) => {
          lines.push(JSON.parse(line) as LogLine);
        },
      },
    },
  }).withTypeProvider<ZodTypeProvider>();
  const registry = new Registry();
  /** Lets the handler of the held route answer. */
  let release = (): void => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const apiMetrics = new ApiMetrics(registry);

  await app.register(metricsPlugin, { apiMetrics });
  app.setErrorHandler(createErrorHandler(app.log));
  app.setNotFoundHandler(createNotFoundHandler(app.log));
  await new SecurityManager().register(app);
  // A root guard registered after the plugin, as the entry point's IP allowlist is: it answers
  // once the route is matched and before its handler runs.
  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.url === REFUSED_ROUTE_PATTERN) {
      return reply.code(403).send({ refused: true });
    }
    return undefined;
  });
  await app.register(
    async (routes) => {
      routes.get("/items/:id", async () => ({ found: true }));
      routes.get("/failure", async () => {
        throw new Error("the route failed");
      });
      routes.get("/in-flight", async () => ({ inFlight: await inFlightOf(registry) }));
      routes.get("/handed-to-not-found", async (_request, reply) => reply.callNotFound());
      routes.get("/held", async () => {
        await released;
        return { held: true };
      });
      routes.get("/refused/:id", async () => ({ refused: false }));
    },
    { prefix: "/v1" }
  );
  await app.ready();
  return { app, registry, lines, release };
}

describe("the API's HTTP metrics over the composed app", () => {
  let composed: Awaited<ReturnType<typeof composeApp>>;

  beforeEach(async () => {
    composed = await composeApp();
  });

  afterEach(async () => {
    composed.release();
    await composed.app.close();
  });

  it("records one request and one duration labelled by the route pattern when a registered route answers", async () => {
    await composed.app.inject({ method: "GET", url: "/v1/items/41" });

    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 1, labels: { method: "GET", status_code: "200", route: ROUTE_PATTERN } },
    ]);
    expect(await durationCountsOf(composed.registry)).toEqual([
      { value: 1, labels: { method: "GET", route: ROUTE_PATTERN, status_class: "2xx" } },
    ]);
  });

  it("records one request and one duration labelled unmatched when no route matches, with no part of the path in a label", async () => {
    await composed.app.inject({ method: "GET", url: "/nowhere/71?token=opaque-value" });

    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 1, labels: { method: "GET", status_code: "404", route: UNMATCHED_LABEL } },
    ]);
    expect(await durationCountsOf(composed.registry)).toEqual([
      { value: 1, labels: { method: "GET", route: UNMATCHED_LABEL, status_class: "4xx" } },
    ]);
    const exposition = await composed.registry.metrics();
    expect(exposition).not.toContain("nowhere");
    expect(exposition).not.toContain("opaque-value");
  });

  it("labels two URLs of one route and a URL with a query string by the one route pattern", async () => {
    for (const url of ["/v1/items/1", "/v1/items/2", "/v1/items/3?expand=all"]) {
      await composed.app.inject({ method: "GET", url });
    }

    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 3, labels: { method: "GET", status_code: "200", route: ROUTE_PATTERN } },
    ]);
  });

  it("counts a failed request once as a request and once as an error of its route", async () => {
    const response = await composed.app.inject({ method: "GET", url: FAILING_ROUTE });

    expect(response.statusCode).toBe(500);
    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 1, labels: { method: "GET", status_code: "500", route: FAILING_ROUTE } },
    ]);
    expect(await samplesOf(familyOf(composed.registry, ERRORS_BY_ROUTE))).toEqual([
      {
        value: 1,
        labels: { endpoint: FAILING_ROUTE, status_code: "500", error_category: "server_error" },
      },
    ]);
  });

  it("observes the duration the request's completion line reports and answers with a positive X-Response-Time", async () => {
    const response = await composed.app.inject({ method: "GET", url: "/v1/items/7" });

    const completion = composed.lines.find((line) => line.msg === "request completed");
    const responseTimeMs = Number(completion?.responseTime);
    const header = String(response.headers["x-response-time"]);
    expect(responseTimeMs).toBeGreaterThan(0);
    expect(await durationSumOf(composed.registry)).toBeCloseTo(responseTimeMs / 1000, 9);
    expect(header).toMatch(/^\d+ms$/);
    expect(Number.parseInt(header, 10)).toBeGreaterThan(0);
    // The header is set before the response finishes, so its rounded-up time cannot pass the
    // completion line's.
    expect(Number.parseInt(header, 10)).toBeLessThanOrEqual(Math.ceil(responseTimeMs));
  });

  it("answers a failed route with the request id as the body's correlation id, the id its lines carry", async () => {
    const response = await composed.app.inject({ method: "GET", url: FAILING_ROUTE });

    const { correlationId } = response.json<{ correlationId: string }>();
    const incoming = composed.lines.find((line) => line.msg === "incoming request");
    const failure = composed.lines.find((line) => "correlationId" in line);
    expect(incoming?.reqId).toBe(correlationId);
    expect(failure).toMatchObject({ requestId: correlationId, correlationId });
  });

  it("answers an unmatched path with the request id as the body's correlation id, the id its lines carry", async () => {
    const response = await composed.app.inject({ method: "GET", url: "/nowhere" });

    const { correlationId } = response.json<{ correlationId: string }>();
    const incoming = composed.lines.find((line) => line.msg === "incoming request");
    const failure = composed.lines.find((line) => "correlationId" in line);
    expect(response.statusCode).toBe(404);
    expect(incoming?.reqId).toBe(correlationId);
    expect(failure).toMatchObject({ requestId: correlationId, correlationId });
  });

  it("answers a failed route with the server's own request id as the body's correlation id, none of the ids the client's headers chose", async () => {
    const headers = makeClientIdHeaders();

    const response = await composed.app.inject({ method: "GET", url: FAILING_ROUTE, headers });

    const { correlationId } = response.json<{ correlationId: string }>();
    const incoming = composed.lines.find((line) => line.msg === "incoming request");
    const failure = composed.lines.find((line) => "correlationId" in line);
    expect(incoming?.reqId).toBe(correlationId);
    expect(failure).toMatchObject({ requestId: correlationId, correlationId });
    expect(Object.values(headers)).not.toContain(correlationId);
  });

  it("generates the request id itself when every header of the request, whatever its name, holds an id the client chose", () => {
    const id = idGivenWhenEveryHeaderNamesOne(composed.app);

    expect(id).not.toBe(CLIENT_CHOSEN_ID);
    expect(id).toMatch(SERVER_ID);
  });

  it("records one request labelled unmatched when the path is registered for another method only, with no part of the path in a label", async () => {
    await composed.app.inject({ method: "DELETE", url: "/v1/items/item-of-another-method" });

    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 1, labels: { method: "DELETE", status_code: "404", route: UNMATCHED_LABEL } },
    ]);
    const exposition = await composed.registry.metrics();
    expect(exposition).not.toContain("/v1/items");
    expect(exposition).not.toContain("item-of-another-method");
  });

  it("records one request labelled unmatched when a route's handler hands the request to the not-found handler, with no part of the path in a label", async () => {
    await composed.app.inject({ method: "GET", url: HANDED_TO_NOT_FOUND_ROUTE });

    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 1, labels: { method: "GET", status_code: "404", route: UNMATCHED_LABEL } },
    ]);
    expect(await composed.registry.metrics()).not.toContain("handed-to-not-found");
  });

  it("records one request labelled by its route pattern and releases it from flight when a root onRequest hook refuses it before its handler", async () => {
    const response = await composed.app.inject({ method: "GET", url: "/v1/refused/9" });

    expect(response.statusCode).toBe(403);
    expect(await samplesOf(familyOf(composed.registry, REQUESTS))).toEqual([
      { value: 1, labels: { method: "GET", status_code: "403", route: REFUSED_ROUTE_PATTERN } },
    ]);
    await until(async () => (await inFlightOf(composed.registry)) === 0, {
      description: "the in-flight gauge to read 0 once the refused response closed",
    });
  });

  it("counts a request in flight while its handler runs and releases it once its response closes", async () => {
    const response = await composed.app.inject({ method: "GET", url: "/v1/in-flight" });

    expect(response.json()).toEqual({ inFlight: 1 });
    await until(async () => (await inFlightOf(composed.registry)) === 0, {
      description: "the in-flight gauge to read 0 once the response closed",
    });
  });

  it("releases a request from flight when the client drops the connection while its handler runs", async () => {
    await composed.app.listen({ host: "127.0.0.1", port: 0 });
    const { port } = composed.app.server.address() as AddressInfo;
    const abandoned = httpRequest({ host: "127.0.0.1", port, path: HELD_ROUTE });
    const dropped = once(abandoned, "error");
    abandoned.end();
    await until(async () => (await inFlightOf(composed.registry)) === 1, {
      description: "the held request to be in flight",
    });

    abandoned.destroy(new Error("the client went away"));
    await dropped;

    await until(async () => (await inFlightOf(composed.registry)) === 0, {
      description: "the in-flight gauge to read 0 while the handler still runs",
    });
    expect(await inFlightOf(composed.registry)).toBe(0);
  });
});
