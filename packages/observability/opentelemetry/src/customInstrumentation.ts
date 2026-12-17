/**
 * @file customInstrumentation.ts
 * @description Custom OpenTelemetry instrumentation for business logic — wraps publishing,
 *              provider API, and database spans with semantic attributes.
 * @layer infrastructure
 */
import {
  trace,
  SpanStatusCode,
  SpanKind,
  type Attributes,
  type Span,
  type SpanOptions,
  type Tracer,
} from "@opentelemetry/api";
import pino from "pino";

const logger = pino({ name: "custom-instrumentation" });

// Get tracer instance
const getTracer = () => trace.getTracer("social-cms-custom", "1.0.0");

/** How an instrumented operation ended, and after how many milliseconds. */
type Outcome =
  | { readonly ok: true; readonly duration: number }
  | { readonly ok: false; readonly duration: number; readonly error: unknown };

interface RecordedOperation extends SpanOptions {
  readonly name: string;
  /** The prefix of the attributes that record the outcome: `<prefix>.success`, `.error`, `.duration_ms`. */
  readonly outcomePrefix: string;
  /** Called once the outcome is on the span, before the span ends. */
  readonly onOutcome?: (outcome: Outcome, span: Span) => void;
}

/**
 * Runs an operation inside a span of its own, records its outcome and duration on it, and ends it.
 * The operation's answer is returned and its error is rethrown, both as they are.
 */
const recordOperation = async <T>(
  tracer: Tracer,
  { name, outcomePrefix, onOutcome, ...options }: RecordedOperation,
  fn: (span: Span) => Promise<T>
): Promise<T> =>
  tracer.startActiveSpan(name, options, async (span) => {
    const startTime = Date.now();
    try {
      const result = await fn(span);
      const duration = Date.now() - startTime;
      span.setStatus({ code: SpanStatusCode.OK });
      span.setAttributes({
        [`${outcomePrefix}.success`]: true,
        [`${outcomePrefix}.duration_ms`]: duration,
      });
      onOutcome?.({ ok: true, duration }, span);
      return result;
    } catch (error) {
      const duration = Date.now() - startTime;
      const message = error instanceof Error ? error.message : String(error);
      span.setStatus({ code: SpanStatusCode.ERROR, message });
      span.setAttributes({
        [`${outcomePrefix}.success`]: false,
        [`${outcomePrefix}.error`]: message,
        [`${outcomePrefix}.duration_ms`]: duration,
      });
      onOutcome?.({ ok: false, duration, error }, span);
      throw error;
    } finally {
      span.end();
    }
  });

/**
 * Instrumentation wrapper for social media publishing operations
 */
export class PublishingInstrumentation {
  private tracer: Tracer;

  constructor() {
    this.tracer = getTracer();
  }

  /**
   * @method instrumentPublishing
   * @description Runs a publishing operation inside a span that names its provider, channel and
   *              content type, and records its outcome and duration on the span.
   * @param operation - The publishing operation's name
   * @param provider - The social network published to
   * @param channelId - The channel published to
   * @param contentType - The kind of content published
   * @param fn - The operation, given its span
   * @param metadata - Further attributes for the span
   * @returns What the operation returns; its error is rethrown after it is recorded
   */
  async instrumentPublishing<T>(
    operation: string,
    provider: string,
    channelId: string,
    contentType: "single" | "thread" | "story",
    fn: (span: Span) => Promise<T>,
    metadata?: Attributes
  ): Promise<T> {
    const fields = { operation, provider, channelId, contentType };
    return recordOperation(
      this.tracer,
      {
        name: `publishing.${operation}`,
        kind: SpanKind.INTERNAL,
        attributes: {
          "social.operation": operation,
          "social.provider": provider,
          "social.channel_id": channelId,
          "social.content_type": contentType,
          "business.domain": "content_publishing",
          ...metadata,
        },
        outcomePrefix: "social",
        onOutcome: (outcome, span) => {
          const entry = {
            ...fields,
            duration: outcome.duration,
            traceId: span.spanContext().traceId,
          };
          if (outcome.ok) {
            logger.info(entry, "Publishing operation completed successfully");
          } else {
            logger.error({ error: outcome.error, ...entry }, "Publishing operation failed");
          }
        },
      },
      fn
    );
  }

  /**
   * @method instrumentProviderAPI
   * @description Runs a call to a social provider's API inside a client span, and records its
   *              outcome and duration on the span.
   * @param provider - The provider called
   * @param endpoint - The endpoint called
   * @param method - The HTTP method of the call
   * @param fn - The call, given its span
   * @param requestMetadata - Further attributes for the span
   * @returns What the call returns; its error is rethrown after it is recorded
   */
  async instrumentProviderAPI<T>(
    provider: string,
    endpoint: string,
    method: string,
    fn: (span: Span) => Promise<T>,
    requestMetadata?: Attributes
  ): Promise<T> {
    return recordOperation(
      this.tracer,
      {
        name: `provider.${provider}.${endpoint}`,
        kind: SpanKind.CLIENT,
        attributes: {
          "social.provider": provider,
          "social.api.endpoint": endpoint,
          "social.api.method": method,
          "business.domain": "provider_integration",
          ...requestMetadata,
        },
        outcomePrefix: "social.api",
      },
      fn
    );
  }
}

/**
 * Database operation instrumentation
 */
export class DatabaseInstrumentation {
  private tracer: Tracer;

  constructor() {
    this.tracer = getTracer();
  }

  /**
   * @method instrumentQuery
   * @description Runs a database operation inside a client span that names its operation and
   *              table, and records its outcome and duration on the span.
   * @param operation - The operation's kind
   * @param table - The table it acts on
   * @param fn - The operation, given its span
   * @param queryMetadata - Further attributes for the span
   * @returns What the operation returns; its error is rethrown after it is recorded
   */
  async instrumentQuery<T>(
    operation: string,
    table: string,
    fn: (span: Span) => Promise<T>,
    queryMetadata?: Attributes
  ): Promise<T> {
    return recordOperation(
      this.tracer,
      {
        name: `db.${operation}.${table}`,
        kind: SpanKind.CLIENT,
        attributes: {
          "db.operation": operation,
          "db.table": table,
          "db.system": "postgresql",
          "business.domain": "data_access",
          ...queryMetadata,
        },
        outcomePrefix: "db",
      },
      fn
    );
  }
}

// Export singleton instances
export const publishingInstrumentation = new PublishingInstrumentation();
export const databaseInstrumentation = new DatabaseInstrumentation();
