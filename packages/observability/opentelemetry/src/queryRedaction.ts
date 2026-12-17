/**
 * @file queryRedaction.ts
 * @description The pure half of the telemetry query redaction: the function that replaces the
 *              values of the sensitive query parameters in any string, and its variant for one
 *              attribute value. The names are the list of `sentryDataCollection.ts`. It imports no
 *              OpenTelemetry package at run time, so the API's Sentry initializer can use it at
 *              boot with tracing off; the span processor, the exporter guard and the reporter that
 *              apply it to spans live in `spanQueryRedaction.ts`. A span carries a query in
 *              `url.full`, `url.query`, `url.path` or `http.target`, and an OAuth callback's query
 *              carries the authorization code and the state that redeem it; an exported span is
 *              read by whoever reads the tracing backend, so these values must never reach it.
 * @layer infrastructure
 */
import type { AttributeValue } from "@opentelemetry/api";

import { SENSITIVE_QUERY_PARAMETERS } from "./sentryDataCollection.js";

/** The value written in place of a sensitive one: the form `@opentelemetry/instrumentation-http` writes. */
export const REDACTED_QUERY_VALUE = "REDACTED";

const SENSITIVE_NAMES: ReadonlySet<string> = new Set(SENSITIVE_QUERY_PARAMETERS);

/**
 * Attributes that hold a query without the rest of its URL, and may hold it without its `?`: the
 * HTTP and undici instrumentations write `url.query` so.
 */
const QUERY_ONLY_ATTRIBUTES: ReadonlySet<string> = new Set(["url.query", "http.query"]);

/**
 * One `name=value` parameter that follows a `?`, an `&` or a `#`: the delimiter, the name and the
 * value. The value ends at the next delimiter or at white space, so each URL of a free-text string,
 * such as an error message, is read on its own; `#` counts as a delimiter because an OAuth
 * implicit-grant redirect carries its token in the fragment.
 */
const PARAMETER = /([?&#])([^=&#?\s]+)=([^&#?\s]*)/g;

/**
 * Reads a parameter name the way a query parser does: `+` is a space, then percent escapes are
 * decoded. A name whose escapes do not decode is compared as written.
 */
const decodeParameterName = (name: string): string => {
  const spaced = name.replaceAll("+", " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
};

/**
 * @description Replaces the value of every sensitive query parameter a string holds with
 *              `REDACTED` and keeps its name, as written. A parameter is a `name=value` pair after a
 *              `?`, an `&` or a `#`; every other parameter and the rest of the URL stay exactly as
 *              written, encoding included. A value runs to the next `&`, `#`, `?` or white space, so
 *              punctuation attached after a sensitive value in free text, such as a closing
 *              parenthesis or quote, is replaced with it: an over-redaction, never a leak. A string
 *              with no such parameter comes back unchanged, and no input makes it throw.
 * @param value - Any string: a URL, a path, a query with its `?`, a span name or a message
 * @returns The string with every sensitive value replaced
 */
export function redactSensitiveQueryParameters(value: string): string {
  return value.replace(PARAMETER, (parameter, delimiter: string, name: string) =>
    SENSITIVE_NAMES.has(decodeParameterName(name))
      ? `${delimiter}${name}=${REDACTED_QUERY_VALUE}`
      : parameter
  );
}

/** Redacts one string attribute: an attribute that holds a query alone is read as one. */
const redactStringAttribute = (key: string, value: string): string =>
  QUERY_ONLY_ATTRIBUTES.has(key) && !value.startsWith("?")
    ? redactSensitiveQueryParameters(`?${value}`).slice(1)
    : redactSensitiveQueryParameters(value);

/**
 * How many lists and maps one inside another are read. A deeper value is replaced whole: nothing here
 * records one, and following it to the end could exhaust the stack of the code that ends the span.
 */
const MAX_DEPTH = 8;

/** Whether a value holds others by name, as a map attribute does. */
const isMap = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null;

/**
 * Redacts every string inside a value of any shape, each read under the key that names it. A list or
 * a map with nothing to redact comes back itself; otherwise the changed levels are copies. Bytes are
 * replaced, because a text may travel in them and no reader here tells which.
 */
const redactValue = (key: string, value: unknown, depth = 0): unknown => {
  if (typeof value === "string") return redactStringAttribute(key, value);
  if (!isMap(value)) return value;
  if (ArrayBuffer.isView(value) || depth === MAX_DEPTH) return REDACTED_QUERY_VALUE;
  if (Array.isArray(value)) {
    const items = value.map((item: unknown) => redactValue(key, item, depth + 1));
    return items.some((item, index) => item !== value[index]) ? items : value;
  }
  const entries = Object.entries(value).map(([name, item]) => [
    name,
    redactValue(name, item, depth + 1),
  ]);
  return entries.some(([name, item]) => item !== value[name as string])
    ? Object.fromEntries(entries)
    : value;
};

/**
 * @description Redacts one attribute value of a span: a string, and each string inside a list or a
 *              map, since a span accepts structured values; bytes, and what lies
 *              deeper than `MAX_DEPTH`, are replaced whole. `url.query` and
 *              `http.query` are read as a query even without their leading `?`. Numbers and
 *              booleans, and a value with nothing to redact, come back as the very value given, so a
 *              caller can tell a change by identity.
 * @param key - The attribute's key
 * @param value - The attribute's value
 * @returns The value with every sensitive query value replaced, or the text that stands for a value
 *          replaced whole
 */
export function redactSensitiveQueryAttribute<T extends AttributeValue>(
  key: string,
  value: T
): T | string {
  return redactValue(key, value) as T | string;
}
