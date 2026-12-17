/**
 * @file telemetryTracesOnly.test.ts
 * @description Proves that `SocialMediaTelemetry` sends traces and nothing else, whatever the
 *              environment names: given no metric reader and no log processor, the NodeSDK builds
 *              its own from `OTEL_METRICS_EXPORTER` and `OTEL_LOGS_EXPORTER`, which would open a
 *              metrics port that asks for no credential and send log records no redaction read. The
 *              OTLP case points both signals at a local server, records one of each and reads what
 *              arrived after `shutdown()`, which flushes; the Prometheus case watches for a server
 *              that starts to listen, which that exporter does while the set-up is built.
 * @layer infrastructure
 */
import { createServer, type Server } from "node:http";
import { Server as NetServer } from "node:net";
import { logs, metrics } from "@opentelemetry/api";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SocialMediaTelemetry } from "../src/index.js";

const LOOPBACK = "127.0.0.1";
const CONFIG = { serviceName: "traces-only-test", serviceVersion: "1.0.0", environment: "test" };

let server: Server;
let endpoint: string;
let receivedPaths: (string | undefined)[];

beforeAll(async () => {
  server = createServer((request, response) => {
    receivedPaths.push(request.url);
    request.resume();
    response.setHeader("content-type", "application/json");
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  endpoint = `http://${LOOPBACK}:${port}`;
});

beforeEach(() => {
  receivedPaths = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("SocialMediaTelemetry under an environment that names other exporters", () => {
  it("sends no metric and no log record to the OTLP endpoint the environment names", async () => {
    vi.stubEnv("OTEL_METRICS_EXPORTER", "otlp");
    vi.stubEnv("OTEL_LOGS_EXPORTER", "otlp");
    vi.stubEnv("OTEL_EXPORTER_OTLP_PROTOCOL", "http/json");
    vi.stubEnv("OTEL_EXPORTER_OTLP_ENDPOINT", endpoint);
    const telemetry = new SocialMediaTelemetry(CONFIG);
    await telemetry.start();

    metrics.getMeter("traces-only").createCounter("probe_total").add(1);
    logs.getLogger("traces-only").emit({ body: "probe" });
    await telemetry.shutdown();

    expect(receivedPaths).toEqual([]);
  });

  it("opens no port when the environment names the Prometheus exporter", async () => {
    vi.stubEnv("OTEL_METRICS_EXPORTER", "prometheus");
    vi.stubEnv("OTEL_EXPORTER_PROMETHEUS_PORT", "0");
    const listen = vi.spyOn(NetServer.prototype, "listen");

    const telemetry = new SocialMediaTelemetry(CONFIG);
    await telemetry.start();
    await telemetry.shutdown();

    expect(listen.mock.calls).toEqual([]);
  });
});
