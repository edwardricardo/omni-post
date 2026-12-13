/**
 * @file apiMetrics.http.test.ts
 * @description Tests for ApiMetrics - Initialization
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import * as client from "prom-client";
import { ApiMetrics } from "../../src/metrics/apiMetrics.js";
import { createTestRegistry, getCounterValue, getGaugeValue } from "./apiMetrics.test-helpers.js";

describe("ApiMetrics - Initialization", () => {
  it("should set initial healthy state", async () => {
    const registry = createTestRegistry();
    const apiMetrics = new ApiMetrics(registry);

    const healthValue = await getGaugeValue(apiMetrics.metrics.apiHealth);

    expect(healthValue).toBe(1);
  });

  it("should clear existing metrics on initialization", () => {
    const registry = createTestRegistry();

    new ApiMetrics(registry);

    expect(() => {
      new ApiMetrics(registry);
    }).not.toThrow();
  });

  it("should return registry for metrics endpoint", () => {
    const registry = createTestRegistry();
    const apiMetrics = new ApiMetrics(registry);

    const returnedRegistry = apiMetrics.getRegistry();

    expect(returnedRegistry).toBe(registry);
  });
});

describe("ApiMetrics - HTTP Request Metrics", () => {
  let registry: client.Registry;
  let apiMetrics: ApiMetrics;

  beforeEach(() => {
    registry = createTestRegistry();
    apiMetrics = new ApiMetrics(registry);
  });

  it("should record successful HTTP request", async () => {
    const method = "GET";
    const route = "/api/posts";
    const statusCode = 200;

    const beforeCount = await getCounterValue(apiMetrics.metrics.httpRequests, {
      method,
      route,
      status_code: statusCode.toString(),
    });

    apiMetrics.recordRequest({ method, route, statusCode, durationSeconds: 0.05 });

    const afterCount = await getCounterValue(apiMetrics.metrics.httpRequests, {
      method,
      route,
      status_code: statusCode.toString(),
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });

  it("should track in-flight requests", async () => {
    const beforeInFlight = await getGaugeValue(apiMetrics.metrics.httpRequestsInFlight);

    const endRequest = apiMetrics.startRequest();

    const duringInFlight = await getGaugeValue(apiMetrics.metrics.httpRequestsInFlight);

    endRequest();

    const afterInFlight = await getGaugeValue(apiMetrics.metrics.httpRequestsInFlight);

    expect(duringInFlight > beforeInFlight).toBeTruthy();
    expect(afterInFlight).toBe(beforeInFlight);
  });

  it("should group status codes by class", async () => {
    const method = "GET";
    const route = "/api/posts";

    for (const statusCode of [200, 404, 500]) {
      apiMetrics.recordRequest({ method, route, statusCode, durationSeconds: 0.05 });
    }

    const count200 = await getCounterValue(apiMetrics.metrics.httpRequests, {
      method,
      route,
      status_code: "200",
    });
    const count404 = await getCounterValue(apiMetrics.metrics.httpRequests, {
      method,
      route,
      status_code: "404",
    });
    const count500 = await getCounterValue(apiMetrics.metrics.httpRequests, {
      method,
      route,
      status_code: "500",
    });

    expect(count200 > 0).toBeTruthy();
    expect(count404 > 0).toBeTruthy();
    expect(count500 > 0).toBeTruthy();
  });

  it("should handle different HTTP methods", async () => {
    const methods = ["GET", "POST", "PUT", "DELETE", "PATCH"];
    const route = "/api/posts";

    for (const method of methods) {
      apiMetrics.recordRequest({ method, route, statusCode: 200, durationSeconds: 0.05 });

      const count = await getCounterValue(apiMetrics.metrics.httpRequests, {
        method,
        route,
        status_code: "200",
      });

      expect(count > 0).toBeTruthy();
    }
  });

  it("counts a request out once when its end is called twice", async () => {
    const endRequest = apiMetrics.startRequest();

    endRequest();
    endRequest();

    expect(await getGaugeValue(apiMetrics.metrics.httpRequestsInFlight)).toBe(0);
  });

  it("observes the duration it is given under the request's status class", async () => {
    apiMetrics.recordRequest({
      method: "GET",
      route: "/api/posts",
      statusCode: 201,
      durationSeconds: 0.75,
    });

    const { values } = await apiMetrics.metrics.httpDuration.get();
    const sum = values.find(
      (sample) => sample.metricName === "api_http_request_duration_seconds_sum"
    );
    expect(sum).toEqual({
      value: 0.75,
      labels: { method: "GET", route: "/api/posts", status_class: "2xx" },
      metricName: "api_http_request_duration_seconds_sum",
    });
  });

  it("counts one error of the route for a status of 400 or above and none below", async () => {
    const route = "/api/posts";
    for (const statusCode of [200, 302, 404, 503]) {
      apiMetrics.recordRequest({ method: "GET", route, statusCode, durationSeconds: 0.01 });
    }

    const { values } = await apiMetrics.metrics.errorsByEndpoint.get();
    expect(values).toEqual([
      {
        value: 1,
        labels: { endpoint: route, status_code: "404", error_category: "client_error" },
      },
      {
        value: 1,
        labels: { endpoint: route, status_code: "503", error_category: "server_error" },
      },
    ]);
  });
});

describe("ApiMetrics - Database Operation Metrics", () => {
  let registry: client.Registry;
  let apiMetrics: ApiMetrics;

  beforeEach(() => {
    registry = createTestRegistry();
    apiMetrics = new ApiMetrics(registry);
  });

  it("should record successful database operation", async () => {
    const operation = "SELECT";
    const table = "posts";

    const beforeCount = await getCounterValue(apiMetrics.metrics.dbOperations, {
      operation,
      table,
      result: "success",
    });

    const finishFn = apiMetrics.recordDbOperation(operation, table);
    finishFn("success");

    const afterCount = await getCounterValue(apiMetrics.metrics.dbOperations, {
      operation,
      table,
      result: "success",
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });

  it("should record failed database operation", async () => {
    const operation = "INSERT";
    const table = "posts";

    const beforeCount = await getCounterValue(apiMetrics.metrics.dbOperations, {
      operation,
      table,
      result: "error",
    });

    const finishFn = apiMetrics.recordDbOperation(operation, table);
    finishFn("error");

    const afterCount = await getCounterValue(apiMetrics.metrics.dbOperations, {
      operation,
      table,
      result: "error",
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });

  it("should track database operations by type", async () => {
    const operations = ["SELECT", "INSERT", "UPDATE", "DELETE"];
    const table = "posts";

    for (const operation of operations) {
      const finishFn = apiMetrics.recordDbOperation(operation, table);
      finishFn("success");

      const count = await getCounterValue(apiMetrics.metrics.dbOperations, {
        operation,
        table,
        result: "success",
      });

      expect(count > 0).toBeTruthy();
    }
  });

  it("should update database connection count", async () => {
    const pool = "main";
    const count = 10;

    apiMetrics.updateDbConnections(pool, count);

    const gaugeValue = await getGaugeValue(apiMetrics.metrics.dbConnections, { pool });

    expect(gaugeValue).toBe(count);
  });
});
