/**
 * @file prometheusHost.test.ts
 * @description The metrics endpoint of the telemetry set-up answers on every interface, because
 *              Prometheus scrapes it from another container, and the exporter listens on the loopback
 *              address unless it is told otherwise. The exporter is a double that records its options.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const built = vi.hoisted(() => [] as unknown[]);
vi.mock("@opentelemetry/exporter-prometheus", () => ({
  PrometheusExporter: class {
    constructor(options: unknown) {
      built.push(options);
    }
  },
}));

import { SocialMediaTelemetry } from "../src/index.js";

describe("the metrics endpoint of the telemetry set-up", () => {
  beforeEach(() => {
    built.length = 0;
  });

  it("listens on every interface, at the path Prometheus scrapes", () => {
    new SocialMediaTelemetry({
      serviceName: "host-test",
      serviceVersion: "1.0.0",
      environment: "test",
      enablePrometheusExporter: true,
    });

    expect(built).toEqual([expect.objectContaining({ host: "0.0.0.0", endpoint: "/metrics" })]);
  });
});
