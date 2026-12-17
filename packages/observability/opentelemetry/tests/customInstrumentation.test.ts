/**
 * @file customInstrumentation.test.ts
 * @description Holds what the package's own instrumentation records: the name, the kind and every
 *              attribute of the span of a publication, of a call to a Platform and of a database
 *              operation, when the operation succeeds and when it fails, and that the operation's
 *              answer and its error reach the caller unchanged. Also the one log line of a
 *              publication, which carries the trace id that ties it to its span. The spans are read
 *              from memory and the log lines from a double of the logger.
 * @layer infrastructure
 */
import { SpanKind, SpanStatusCode, type Span } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { databaseInstrumentation, publishingInstrumentation } from "../src/index.js";

const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));

vi.mock("pino", () => ({ default: () => log }));

const exporter = new InMemorySpanExporter();
const processor = new SimpleSpanProcessor({ exporter });
const sdk = new NodeSDK({
  autoDetectResources: false,
  spanProcessors: [processor],
  metricReaders: [],
  logRecordProcessors: [],
});

type Operation = (span: Span) => Promise<string>;

interface InstrumentedCase {
  readonly title: string;
  readonly run: (fn: Operation) => Promise<string>;
  readonly name: string;
  readonly kind: SpanKind;
  readonly attributes: Record<string, string>;
  /** The prefix of the attributes that record how the operation ended. */
  readonly outcome: string;
}

const CASES: readonly InstrumentedCase[] = [
  {
    title: "a publication",
    run: (fn) =>
      publishingInstrumentation.instrumentPublishing("publish", "x", "channel-1", "single", fn, {
        "post.id": "post-1",
      }),
    name: "publishing.publish",
    kind: SpanKind.INTERNAL,
    attributes: {
      "social.operation": "publish",
      "social.provider": "x",
      "social.channel_id": "channel-1",
      "social.content_type": "single",
      "business.domain": "content_publishing",
      "post.id": "post-1",
    },
    outcome: "social",
  },
  {
    title: "a call to a Platform",
    run: (fn) =>
      publishingInstrumentation.instrumentProviderAPI("x", "tweets", "POST", fn, {
        "post.id": "post-1",
      }),
    name: "provider.x.tweets",
    kind: SpanKind.CLIENT,
    attributes: {
      "social.provider": "x",
      "social.api.endpoint": "tweets",
      "social.api.method": "POST",
      "business.domain": "provider_integration",
      "post.id": "post-1",
    },
    outcome: "social.api",
  },
  {
    title: "a database operation",
    run: (fn) =>
      databaseInstrumentation.instrumentQuery("insert", "publish_log", fn, { "post.id": "post-1" }),
    name: "db.insert.publish_log",
    kind: SpanKind.CLIENT,
    attributes: {
      "db.operation": "insert",
      "db.table": "publish_log",
      "db.system": "postgresql",
      "business.domain": "data_access",
      "post.id": "post-1",
    },
    outcome: "db",
  },
];

/** The one span the operation recorded, reduced to what the instrumentation decides. */
const recordedSpan = async () => {
  await processor.forceFlush();
  return exporter
    .getFinishedSpans()
    .map(({ name, kind, status, attributes }) => ({ name, kind, status, attributes }));
};

beforeAll(() => {
  sdk.start();
});

afterAll(async () => {
  await sdk.shutdown();
});

beforeEach(() => {
  exporter.reset();
  vi.clearAllMocks();
});

describe("the spans of the package's own instrumentation", () => {
  it.each(CASES)(
    "returns the answer of $title and records its success",
    async ({ run, name, kind, attributes, outcome }) => {
      const answer = await run(async (span) => {
        span.setAttributes({ "set.inside": "yes" });
        return "done";
      });

      expect(answer).toBe("done");
      expect(await recordedSpan()).toEqual([
        {
          name,
          kind,
          status: { code: SpanStatusCode.OK },
          attributes: {
            ...attributes,
            "set.inside": "yes",
            [`${outcome}.success`]: true,
            [`${outcome}.duration_ms`]: expect.any(Number),
          },
        },
      ]);
    }
  );

  it.each(CASES)(
    "rethrows the error of $title and records its failure",
    async ({ run, name, kind, attributes, outcome }) => {
      const failure = new Error("the platform refused");

      await expect(run(async () => Promise.reject(failure))).rejects.toBe(failure);

      expect(await recordedSpan()).toEqual([
        {
          name,
          kind,
          status: { code: SpanStatusCode.ERROR, message: "the platform refused" },
          attributes: {
            ...attributes,
            [`${outcome}.success`]: false,
            [`${outcome}.error`]: "the platform refused",
            [`${outcome}.duration_ms`]: expect.any(Number),
          },
        },
      ]);
    }
  );
});

describe("the log line of a publication", () => {
  const publish = (fn: Operation) =>
    publishingInstrumentation.instrumentPublishing("publish", "x", "channel-1", "thread", fn);

  /** The fields of the line, with the trace id of the one span the publication recorded. */
  const expectedFields = async () => {
    await processor.forceFlush();
    const [span] = exporter.getFinishedSpans();
    return {
      operation: "publish",
      provider: "x",
      channelId: "channel-1",
      contentType: "thread",
      duration: expect.any(Number),
      traceId: span?.spanContext().traceId,
    };
  };

  it("writes one information line when the publication succeeds", async () => {
    await publish(async () => "done");

    expect(log.info.mock.calls).toEqual([
      [await expectedFields(), "Publishing operation completed successfully"],
    ]);
    expect(log.error.mock.calls).toEqual([]);
  });

  it("writes one error line that holds the error when the publication fails", async () => {
    const failure = new Error("the platform refused");

    await expect(publish(async () => Promise.reject(failure))).rejects.toBe(failure);

    expect(log.error.mock.calls).toEqual([
      [{ error: failure, ...(await expectedFields()) }, "Publishing operation failed"],
    ]);
    expect(log.info.mock.calls).toEqual([]);
  });
});
