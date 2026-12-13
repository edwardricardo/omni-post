/**
 * @file metricsMiddleware.test.ts
 * @description The hooks of the HTTP metrics plugin, called directly: `onRequest` counts a request
 *              in flight until its response closes and sets no correlation id; `onResponse` records
 *              the answered request once, labelled by its route pattern or by the fixed word of an
 *              unmatched request, with the duration Fastify measured, its response size, and one
 *              error of its route for a status of 400 or above. The plugin over a composed app is
 *              pinned by `metricsPlugin.composed.test.ts`.
 * @layer infrastructure
 */

import { EventEmitter } from "node:events";
import { describe, it, beforeEach, expect } from "vitest";
import {
  createMetricsMiddleware,
  routeLabelOf,
  UNMATCHED_ROUTE_LABEL,
} from "../../src/middleware/metricsMiddleware.js";
import { ApiMetrics } from "../../src/metrics/apiMetrics.js";
import * as promClient from "prom-client";
import type { FastifyRequest, FastifyReply } from "fastify";

// ============================================================================
// Test Utilities
// ============================================================================

interface MockRequestFields {
  id: string;
  method: string;
  url: string | undefined;
  is404: boolean;
  routeOptions: { url: string | undefined };
  correlationId?: string;
}

// The fields of a Fastify request the hooks and the label read
function createMockRequest(overrides: Partial<MockRequestFields> = {}): FastifyRequest {
  const fields: MockRequestFields = {
    id: "req-metrics",
    method: "GET",
    url: "/api/test",
    is404: false,
    routeOptions: { url: "/api/test" },
    ...overrides,
  };
  return fields as unknown as FastifyRequest;
}

interface MockReplyFields {
  statusCode: number;
  elapsedTime: number;
  headers: Record<string, string>;
}

type MockReply = FastifyReply & { raw: EventEmitter };

// The fields of a Fastify reply the hooks read; `raw` emits the response's `close`
function createMockReply(overrides: Partial<MockReplyFields> = {}): MockReply {
  const { statusCode, elapsedTime, headers }: MockReplyFields = {
    statusCode: 200,
    elapsedTime: 12.5,
    headers: {},
    ...overrides,
  };
  const reply = {
    statusCode,
    elapsedTime,
    raw: new EventEmitter(),
    getHeader: (name: string) => headers[name.toLowerCase()],
  };
  return reply as unknown as MockReply;
}

// Mock done callback
function createMockDone() {
  let called = false;
  const done = () => {
    called = true;
  };
  done.wasCalled = () => called;
  return done;
}

interface Sample {
  value: number;
  labels: Record<string, string | number | undefined>;
}

async function samplesOf(
  metric: promClient.Counter<string> | promClient.Gauge<string> | promClient.Histogram<string>,
  metricName?: string
): Promise<Sample[]> {
  const { values } = await metric.get();
  return values
    .filter(
      (sample) =>
        metricName === undefined || ("metricName" in sample && sample.metricName === metricName)
    )
    .map(({ value, labels }) => ({ value, labels }));
}

// ============================================================================
// Test Setup
// ============================================================================

let metricsRegistry: promClient.Registry;
let apiMetrics: ApiMetrics;
let middleware: ReturnType<typeof createMetricsMiddleware>;

async function inFlight(): Promise<number> {
  const [sample] = await samplesOf(apiMetrics.metrics.httpRequestsInFlight);
  return sample?.value ?? 0;
}

function answer(request: FastifyRequest, reply: MockReply): void {
  middleware.onRequest(request, reply, createMockDone());
  middleware.onResponse(request, reply, createMockDone());
}

// ============================================================================
// Main Test Suite
// ============================================================================

describe("metricsMiddleware Tests", () => {
  beforeEach(() => {
    metricsRegistry = new promClient.Registry();
    apiMetrics = new ApiMetrics(metricsRegistry);
    middleware = createMetricsMiddleware(apiMetrics);
  });

  // ============================================================================
  // Test Group 1: onRequest - Request Initialization
  // ============================================================================

  describe("onRequest - Request Initialization", () => {
    it("counts the request in flight and sets no correlation id of its own", async () => {
      const request = createMockRequest();
      const reply = createMockReply();
      const done = createMockDone();

      middleware.onRequest(request, reply, done);

      expect(request.correlationId).toBe(undefined);
      expect(await inFlight()).toBe(1);
      expect(done.wasCalled()).toBe(true);
    });

    it("counts a POST request in flight until its response closes", async () => {
      const request = createMockRequest({ method: "POST", url: "/api/posts" });
      const reply = createMockReply();

      middleware.onRequest(request, reply, createMockDone());
      const during = await inFlight();
      reply.raw.emit("close");

      expect(during).toBe(1);
      expect(await inFlight()).toBe(0);
    });

    it("counts a PUT request in flight until its response closes", async () => {
      const request = createMockRequest({ method: "PUT", url: "/api/posts/123" });
      const reply = createMockReply();

      middleware.onRequest(request, reply, createMockDone());
      const during = await inFlight();
      reply.raw.emit("close");

      expect(during).toBe(1);
      expect(await inFlight()).toBe(0);
    });

    it("counts a DELETE request in flight until its response closes", async () => {
      const request = createMockRequest({ method: "DELETE", url: "/api/posts/123" });
      const reply = createMockReply();

      middleware.onRequest(request, reply, createMockDone());
      const during = await inFlight();
      reply.raw.emit("close");

      expect(during).toBe(1);
      expect(await inFlight()).toBe(0);
    });
  });

  // ============================================================================
  // Test Group 2: onResponse - Success Cases
  // ============================================================================

  describe("onResponse - Success Cases", () => {
    it("records the response size when the content-length header is present", async () => {
      const request = createMockRequest();
      const reply = createMockReply({ headers: { "content-length": "1024" } });

      answer(request, reply);

      expect(
        await samplesOf(apiMetrics.metrics.responseSize, "api_response_size_bytes_sum")
      ).toEqual([{ value: 1024, labels: { endpoint: "/api/test", status_class: "2xx" } }]);
    });

    it("records a 201 as one request of its route and no error", async () => {
      const request = createMockRequest();
      const reply = createMockReply({ statusCode: 201 });

      answer(request, reply);

      expect(await samplesOf(apiMetrics.metrics.httpRequests)).toEqual([
        { value: 1, labels: { method: "GET", status_code: "201", route: "/api/test" } },
      ]);
      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([]);
    });

    it("records a 204 as one request of its route and no error", async () => {
      const request = createMockRequest();
      const reply = createMockReply({ statusCode: 204 });

      answer(request, reply);

      expect(await samplesOf(apiMetrics.metrics.httpRequests)).toEqual([
        { value: 1, labels: { method: "GET", status_code: "204", route: "/api/test" } },
      ]);
      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([]);
    });

    it("observes the duration Fastify measured for the reply, in seconds", async () => {
      const request = createMockRequest();
      const reply = createMockReply({ elapsedTime: 250 });

      answer(request, reply);

      expect(
        await samplesOf(apiMetrics.metrics.httpDuration, "api_http_request_duration_seconds_sum")
      ).toEqual([
        { value: 0.25, labels: { method: "GET", route: "/api/test", status_class: "2xx" } },
      ]);
    });
  });

  // ============================================================================
  // Test Group 3: onResponse - Error Status Codes
  // ============================================================================

  describe("onResponse - Error Status Codes", () => {
    it("counts a 400 once as a client error of its route", async () => {
      answer(createMockRequest(), createMockReply({ statusCode: 400 }));

      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([
        {
          value: 1,
          labels: { endpoint: "/api/test", status_code: "400", error_category: "client_error" },
        },
      ]);
    });

    it("counts a 429 once as a client error of its route", async () => {
      answer(createMockRequest(), createMockReply({ statusCode: 429 }));

      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([
        {
          value: 1,
          labels: { endpoint: "/api/test", status_code: "429", error_category: "client_error" },
        },
      ]);
    });

    it("counts a 500 once as a server error of its route", async () => {
      answer(createMockRequest(), createMockReply({ statusCode: 500 }));

      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([
        {
          value: 1,
          labels: { endpoint: "/api/test", status_code: "500", error_category: "server_error" },
        },
      ]);
    });

    it("categorizes a 422 as a client error", async () => {
      answer(createMockRequest(), createMockReply({ statusCode: 422 }));

      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([
        {
          value: 1,
          labels: { endpoint: "/api/test", status_code: "422", error_category: "client_error" },
        },
      ]);
    });

    it("categorizes a 504 as a server error", async () => {
      answer(createMockRequest(), createMockReply({ statusCode: 504 }));

      expect(await samplesOf(apiMetrics.metrics.errorsByEndpoint)).toEqual([
        {
          value: 1,
          labels: { endpoint: "/api/test", status_code: "504", error_category: "server_error" },
        },
      ]);
    });
  });

  // ============================================================================
  // Test Group 4: routeLabelOf - Route Label
  // ============================================================================

  describe("routeLabelOf - Route Label", () => {
    it("labels a matched request by its route pattern", () => {
      const request = createMockRequest({
        routeOptions: { url: "/api/posts/:id" },
        url: "/api/posts/123",
      });

      expect(routeLabelOf(request)).toBe("/api/posts/:id");
    });

    it("labels a request no route matched with the fixed word, not its URL", () => {
      const request = createMockRequest({ routeOptions: { url: undefined }, url: "/api/test" });

      expect(routeLabelOf(request)).toBe(UNMATCHED_ROUTE_LABEL);
    });

    it("labels an unmatched URL that carries a query string with the fixed word", () => {
      const request = createMockRequest({
        routeOptions: { url: undefined },
        url: "/api/test?foo=bar&baz=qux",
      });

      expect(routeLabelOf(request)).toBe(UNMATCHED_ROUTE_LABEL);
    });

    it("labels a request with neither a route nor a URL with the fixed word", () => {
      const request = createMockRequest({ routeOptions: { url: undefined }, url: undefined });

      expect(routeLabelOf(request)).toBe(UNMATCHED_ROUTE_LABEL);
    });

    it("labels the root route by its pattern", () => {
      const request = createMockRequest({ routeOptions: { url: "/" }, url: "/" });

      expect(routeLabelOf(request)).toBe("/");
    });

    it("labels an unmatched URL with a complex query string with the fixed word", () => {
      const request = createMockRequest({
        routeOptions: { url: undefined },
        url: "/api/search?q=test&filters[]=active&filters[]=pending&sort=date",
      });

      expect(routeLabelOf(request)).toBe(UNMATCHED_ROUTE_LABEL);
    });

    it("labels a request the not-found handler answers with the fixed word, whatever pattern the handler carries", () => {
      const request = createMockRequest({
        is404: true,
        routeOptions: { url: "/v1/*" },
        url: "/v1/missing",
      });

      expect(routeLabelOf(request)).toBe(UNMATCHED_ROUTE_LABEL);
    });
  });
});
