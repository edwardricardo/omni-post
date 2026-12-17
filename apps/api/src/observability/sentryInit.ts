/**
 * @file sentryInit.ts
 * @description Sentry initialization for the API server.
 *   Reads DSN from MONITORING credentials in PlatformCredentialService.
 *   Must be called after the DI container is set up.
 *   Idempotent — calling multiple times is safe.
 * @layer infrastructure
 */

import * as Sentry from "@sentry/node";
import {
  redactSensitiveQueryAttribute,
  redactSensitiveQueryParameters,
} from "@observability/opentelemetry/queryRedaction.js";
import { SENTRY_DATA_COLLECTION } from "@observability/opentelemetry/sentryDataCollection.js";
import { createLogger } from "../lib/logger.js";
import { env } from "../config/env.js";

const sentryLogger = createLogger("sentry");

let initialized = false;

/** Every category the installed Sentry knows: one it adds fails the typecheck until it is decided. */
type EveryCategory = Required<NonNullable<Sentry.NodeOptions["dataCollection"]>>;

/** The span attribute Sentry's database instrumentations write the connection's user name to. */
const DB_USER_ATTRIBUTE = "db.user";

/** A span as Sentry serializes it for `beforeSendSpan`; `@sentry/node` exports no name for it. */
type SentrySpanJson = Parameters<Parameters<typeof Sentry.withStaticSpan>[0]>[0];

/**
 * @function stripDatabaseUser
 * @description The first step of the `beforeSendSpan` hook, `scrubSpanForSentry`: removes the
 *   `db.user` attribute from a span before Sentry sends it, and changes nothing else. Sentry's own
 *   pg instrumentation writes the connection's user name there on every connect and query span,
 *   beyond the reach of the overrides that hold the OpenTelemetry instrumentations at releases
 *   without it. The boot order is not a control: nothing holds whether `pg` loads before
 *   `initSentry`. The payload gate `apps/api/tests/integration/sentryPayload.integration.test.ts`
 *   runs the order that instruments `pg` and fails when the name reaches the transport. The hook
 *   never drops a span: Sentry honours no `null` here.
 * @param span - A root or child span, as Sentry serializes it immediately before sending.
 * @returns The span itself when it carries no `db.user`; otherwise a copy whose `data` lacks
 *   only that key.
 */
export function stripDatabaseUser(span: SentrySpanJson): SentrySpanJson {
  if (!Object.hasOwn(span.data, DB_USER_ATTRIBUTE)) return span;
  const { [DB_USER_ATTRIBUTE]: _dbUser, ...data } = span.data;
  return { ...span, data };
}

/**
 * Replaces the value of every sensitive query parameter in a span's attributes and description
 * with the telemetry package's redaction, the one its span processor applies to the OpenTelemetry
 * export. Returns the span itself when nothing changes, otherwise a copy.
 */
const redactSpanQueryParameters = (span: SentrySpanJson): SentrySpanJson => {
  let data: SentrySpanJson["data"] | undefined;
  for (const [key, value] of Object.entries(span.data)) {
    if (value === undefined) continue;
    const redacted = redactSensitiveQueryAttribute(key, value);
    if (redacted === value) continue;
    data ??= { ...span.data };
    data[key] = redacted;
  }
  const description =
    span.description === undefined ? undefined : redactSensitiveQueryParameters(span.description);
  if (data === undefined && description === span.description) return span;
  return {
    ...span,
    ...(data !== undefined && { data }),
    ...(description !== undefined && { description }),
  };
};

/**
 * @function scrubSpanForSentry
 * @description The `beforeSendSpan` hook: removes `db.user` through `stripDatabaseUser`, then
 *   replaces the value of every sensitive query parameter in the span's attributes and description
 *   with `REDACTED`, keeping its name: an inbound request's span carries the whole query in
 *   `url.full` and `url.query`. The names are
 *   `SENSITIVE_QUERY_PARAMETERS` of `@observability/opentelemetry`, the list the OpenTelemetry
 *   export uses, so the two channels redact the same parameters. The hook never drops a span.
 * @param span - A root or child span, as Sentry serializes it immediately before sending.
 * @returns The span itself when there is nothing to remove or redact; otherwise a copy.
 */
export function scrubSpanForSentry(span: SentrySpanJson): SentrySpanJson {
  return redactSpanQueryParameters(stripDatabaseUser(span));
}

/**
 * @function initSentry
 * @description Initializes Sentry error tracking. Skips in test environment.
 * @param dsn - Sentry DSN from MONITORING credentials (null to skip)
 * @param environment - Runtime environment name
 * @param tracesSampleRate - Sampling rate for performance traces (0-1), not read when
 *   `TRACING_ENABLED` is on: Sentry then sends errors and no trace
 */
export function initSentry(
  dsn: string | null,
  environment: string = env.NODE_ENV ?? "development",
  tracesSampleRate: number = 0.1
): void {
  if (initialized) return;
  if (environment === "test") return;

  if (!dsn) {
    sentryLogger.info("Sentry DSN not configured — error tracking disabled");
    return;
  }

  Sentry.init({
    dsn,
    environment,
    // With the platform's own tracing on, OpenTelemetry owns the spans and Sentry links its errors to
    // them. Two tracers at once would trace every operation twice and send two unrelated trace ids
    // on each outgoing request.
    ...(env.TRACING_ENABLED
      ? { integrations: [Sentry.openTelemetryIntegration()] }
      : { tracesSampleRate: Math.min(Math.max(tracesSampleRate, 0), 1) }),
    beforeSend(event) {
      if (event.exception?.values) {
        for (const ex of event.exception.values) {
          if (ex.value?.includes("ECONNREFUSED") || ex.value?.includes("ENOTFOUND")) {
            return null;
          }
        }
      }
      return event;
    },
    // One envelope per request, whose spans the hook reads before it leaves. Sentry calls a hook only
    // when it is wrapped for the lifecycle the client runs, and drops the mismatch without a word.
    traceLifecycle: "static",
    beforeSendSpan: Sentry.withStaticSpan(scrubSpanForSentry),
    dataCollection: SENTRY_DATA_COLLECTION satisfies EveryCategory,
  });

  initialized = true;
  sentryLogger.info(
    env.TRACING_ENABLED
      ? { environment, traces: "OpenTelemetry" }
      : { environment, tracesSampleRate },
    env.TRACING_ENABLED
      ? "Sentry initialized for errors alone: TRACING_ENABLED leaves the traces to OpenTelemetry"
      : "Sentry initialized"
  );
}

/**
 * @function captureError
 * @description Captures an exception to Sentry if initialized. Safe to call anytime.
 * @param error - The error to capture
 * @param context - Optional extra context
 */
export function captureError(error: unknown, context?: Record<string, unknown>): void {
  if (!initialized) return;
  if (context) {
    Sentry.captureException(error, { extra: context });
  } else {
    Sentry.captureException(error);
  }
}

export { Sentry };
