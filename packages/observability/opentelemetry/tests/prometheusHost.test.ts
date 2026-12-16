/**
 * @file prometheusHost.test.ts
 * @description The metrics endpoint of the telemetry set-up answers on every interface, at
 *              `/metrics`, with the series of the SDK: the exporter listens on the loopback address
 *              unless it is told otherwise, and serves nothing unless the SDK holds it as a reader.
 * @layer infrastructure
 */
import { networkInterfaces } from "node:os";
import { metrics } from "@opentelemetry/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SocialMediaTelemetry, type TelemetryConfig } from "../src/index.js";

const PORT = 19_464;

/** A telemetry configuration that serves metrics and exports no trace. */
function makeConfig(overrides: Partial<TelemetryConfig> = {}): TelemetryConfig {
  return {
    serviceName: "metrics-endpoint-test",
    serviceVersion: "1.0.0",
    environment: "test",
    enablePrometheusExporter: true,
    ...overrides,
  };
}

/** An address of this machine that is not the loopback one, as another container would use. */
function outsideAddress(): string {
  const found = Object.values(networkInterfaces())
    .flat()
    .find((address) => address?.family === "IPv4" && !address.internal);
  if (!found) throw new Error("this machine has no address but the loopback one to read from");
  return found.address;
}

describe("the metrics endpoint of the telemetry set-up", () => {
  let telemetry: SocialMediaTelemetry;

  beforeEach(() => {
    vi.stubEnv("PROMETHEUS_PORT", String(PORT));
    telemetry = new SocialMediaTelemetry(makeConfig());
  });

  afterEach(async () => {
    await telemetry.shutdown();
    vi.unstubAllEnvs();
  });

  it("serves a counter of the SDK at /metrics, on an address other than the loopback one", async () => {
    await telemetry.start();
    metrics.getMeter("endpoint").createCounter("endpoint_probe").add(3);

    const response = await fetch(`http://${outsideAddress()}:${PORT}/metrics`);

    expect(response.status).toBe(200);
    expect(await response.text()).toMatch(/^endpoint_probe_total(\{[^}]*\})? 3$/m);
  });
});
