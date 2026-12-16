/**
 * @file sentryDataCollection.ts
 * @description What an event may carry to Sentry, for the API and both portals: the one list each
 *              `Sentry.init` passes as `dataCollection`. Sentry's own default collects a request's
 *              cookies, headers and body, and a Member's password travels in a body, so every
 *              category is decided here and none is left to the library
 *              (https://docs.sentry.io/platforms/javascript/configuration/options/#dataCollection).
 *              It imports no Sentry package, so a portal's browser bundle takes the list alone.
 * @layer infrastructure
 */
import { SENSITIVE_QUERY_PARAMETERS } from "./queryRedaction.js";

/**
 * The categories of data Sentry may collect. A header travels only when it is named here: a list of
 * the forbidden ones would let through the next header that carries a token. A query parameter
 * travels with its value unless it is one of `SENSITIVE_QUERY_PARAMETERS`, the rule of every
 * telemetry channel.
 */
export const SENTRY_DATA_COLLECTION = {
  userInfo: false,
  cookies: false,
  httpHeaders: {
    request: { allow: ["accept-language", "content-length", "content-type", "user-agent"] },
    response: { allow: ["content-length", "content-type"] },
  },
  httpBodies: [],
  urlQueryParams: { deny: [...SENSITIVE_QUERY_PARAMETERS] },
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 7,
};
