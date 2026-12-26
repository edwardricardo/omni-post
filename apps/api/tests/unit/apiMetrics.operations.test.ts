/**
 * @file apiMetrics.operations.test.ts
 * @description Tests for ApiMetrics - Queue Operation Metrics
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import * as client from "prom-client";
import { ApiMetrics } from "../../src/metrics/apiMetrics.js";
import { createTestRegistry, getCounterValue } from "./apiMetrics.test-helpers.js";

describe("ApiMetrics - Queue Operation Metrics", () => {
  let registry: client.Registry;
  let apiMetrics: ApiMetrics;

  beforeEach(() => {
    registry = createTestRegistry();
    apiMetrics = new ApiMetrics(registry);
  });

  it("should record queue operation", async () => {
    const operation = "enqueue";
    const queueName = "publish";

    const beforeCount = await getCounterValue(apiMetrics.metrics.queueOperations, {
      operation,
      queue_name: queueName,
      result: "success",
    });

    const finishFn = apiMetrics.recordQueueOperation(operation, queueName);
    finishFn("success");

    const afterCount = await getCounterValue(apiMetrics.metrics.queueOperations, {
      operation,
      queue_name: queueName,
      result: "success",
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });
});
