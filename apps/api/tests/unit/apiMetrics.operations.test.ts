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

describe("ApiMetrics - Storage Operation Metrics", () => {
  let registry: client.Registry;
  let apiMetrics: ApiMetrics;

  beforeEach(() => {
    registry = createTestRegistry();
    apiMetrics = new ApiMetrics(registry);
  });

  it("should record storage operation", async () => {
    const operation = "upload";
    const provider = "s3";

    const beforeCount = await getCounterValue(apiMetrics.metrics.storageOperations, {
      operation,
      provider,
      result: "success",
    });

    const finishFn = apiMetrics.recordStorageOperation(operation, provider);
    finishFn("success");

    const afterCount = await getCounterValue(apiMetrics.metrics.storageOperations, {
      operation,
      provider,
      result: "success",
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });

  it("should track different storage providers", async () => {
    const providers = ["s3", "gcs", "azure"];
    const operation = "upload";

    for (const provider of providers) {
      const finishFn = apiMetrics.recordStorageOperation(operation, provider);
      finishFn("success");

      const count = await getCounterValue(apiMetrics.metrics.storageOperations, {
        operation,
        provider,
        result: "success",
      });

      expect(count > 0).toBeTruthy();
    }
  });
});

describe("ApiMetrics - Error Recording", () => {
  let registry: client.Registry;
  let apiMetrics: ApiMetrics;

  beforeEach(() => {
    registry = createTestRegistry();
    apiMetrics = new ApiMetrics(registry);
  });

  it("should record recoverable error", async () => {
    const component = "database";
    const errorType = "timeout";
    const isRecoverable = true;

    const beforeCount = await getCounterValue(apiMetrics.metrics.errorsByType, {
      component,
      error_type: errorType,
      recoverable: "true",
    });

    apiMetrics.recordError(component, errorType, isRecoverable);

    const afterCount = await getCounterValue(apiMetrics.metrics.errorsByType, {
      component,
      error_type: errorType,
      recoverable: "true",
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });

  it("should record non-recoverable error", async () => {
    const component = "auth";
    const errorType = "invalid_credentials";
    const isRecoverable = false;

    const beforeCount = await getCounterValue(apiMetrics.metrics.errorsByType, {
      component,
      error_type: errorType,
      recoverable: "false",
    });

    apiMetrics.recordError(component, errorType, isRecoverable);

    const afterCount = await getCounterValue(apiMetrics.metrics.errorsByType, {
      component,
      error_type: errorType,
      recoverable: "false",
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });

  it("should record validation error", async () => {
    const endpoint = "/api/posts";
    const field = "content";
    const validationType = "required";

    const beforeCount = await getCounterValue(apiMetrics.metrics.validationErrors, {
      endpoint,
      field,
      validation_type: validationType,
    });

    apiMetrics.recordValidationError(endpoint, field, validationType);

    const afterCount = await getCounterValue(apiMetrics.metrics.validationErrors, {
      endpoint,
      field,
      validation_type: validationType,
    });

    expect(afterCount > beforeCount).toBeTruthy();
  });
});
