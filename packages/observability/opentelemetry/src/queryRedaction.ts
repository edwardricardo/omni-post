/**
 * @file queryRedaction.ts
 * @description The pure half of the telemetry query redaction: the function that replaces the values
 *              of the sensitive query parameters in any string, and its variant for one attribute
 *              value. The names are the list of `sentryDataCollection.ts`. It imports no OpenTelemetry package at run time, so
 *              the API's Sentry initializer can use it at boot with tracing off; the span processor,
 *              the exporter guard and the reporter that apply it to spans live in
 *              `spanQueryRedaction.ts`. A span carries a query in `url.full`, `url.query`,
 *              `url.path` or `http.target`, and an OAuth callback's query carries the authorization
 *              code and the state that redeem it; an exported span is read by whoever reads the
 *              tracing backend, so these values must never reach it.
 * @layer infrastructure
 */
import type { AttributeValue } from "@opentelemetry/api";

import { SENSITIVE_QUERY_PARAMETERS } from "./sentryDataCollection.js";

/** The value written in place of a sensitive one: the form `@opentelemetry/instrumentation-http` writes. */
export const REDACTED_QUERY_VALUE = "REDACTED";

const SENSITIVE_NAMES: ReadonlySet<string> = new Set(SENSITIVE_QUERY_PARAMETERS);

/**
 * Attributes that hold a query without the rest of its URL. The HTTP instrumentation writes
 * `url.query` without its `?` and the undici instrumentation with it; Sentry writes `http.query`
 * without it.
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

/** Whether an attribute value is an array whose items are strings or empty. */
const isStringArray = (value: AttributeValue): value is (string | null | undefined)[] =>
  Array.isArray(value) &&
  value.every((item) => item === null || item === undefined || typeof item === "string");

/**
 * @description Redacts one attribute value of a span: a string, or each string of a string array.
 *              `url.query` and `http.query` are read as a query even without their leading `?`.
 *              Numbers and booleans, and a value with nothing to redact, come back as the very value
 *              given, so a caller can tell a change by identity.
 * @param key - The attribute's key
 * @param value - The attribute's value
 * @returns The value with every sensitive query value replaced
 */
export function redactSensitiveQueryAttribute(key: string, value: AttributeValue): AttributeValue {
  if (typeof value === "string") return redactStringAttribute(key, value);
  if (!isStringArray(value)) return value;
  const redacted = value.map((item) =>
    typeof item === "string" ? redactStringAttribute(key, item) : item
  );
  return redacted.some((item, index) => item !== value[index]) ? redacted : value;
}
