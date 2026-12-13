/**
 * @file metricsMiddleware.ts
 * @description The API's HTTP metrics plugin: root hooks that count every request a route or the
 *              not-found handler answers, once, by method, route pattern and status, with the
 *              duration Fastify measured for it, and that keep the in-flight gauge. A label never
 *              takes the raw URL, so a scan of unknown paths adds no series. The plugin sets no
 *              correlation id: the request's own id is the one its lines and its failure carry.
 * @layer infrastructure
 */
import fp from "fastify-plugin";
import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import type { ApiMetrics } from "../metrics/apiMetrics.js";

/** The route label of a request no route matched: one fixed word, whatever its path. */
export const UNMATCHED_ROUTE_LABEL = "unmatched";

export interface MetricsPluginOptions {
  apiMetrics: ApiMetrics;
}

/**
 * @function routeLabelOf
 * @description Names the route a request reached by its pattern, never by its URL, so two URLs of
 *              one route, or one URL with a query string, share a series. A request the not-found
 *              handler answers carries no pattern, whatever sent it there, and Fastify derives
 *              `request.is404` from that same absent pattern, so the one check covers both.
 * @param request - The request being counted
 * @returns The matched route's pattern, or the fixed word for a request no route matched
 */
export function routeLabelOf(request: FastifyRequest): string {
  return request.routeOptions.url ?? UNMATCHED_ROUTE_LABEL;
}

/**
 * @function createMetricsMiddleware
 * @description Builds the two hooks of the metrics plugin.
 * @param apiMetrics - The metrics the hooks record on
 * @returns `onRequest`, which counts the request in flight until its response closes, and
 *          `onResponse`, which records the answered request once
 */
export function createMetricsMiddleware(apiMetrics: ApiMetrics) {
  return {
    onRequest: (_request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction) => {
      // `close` fires once per response, after it finished or when the client went away first,
      // where `onResponse` never runs: releasing on it keeps an aborted request from staying in
      // flight.
      reply.raw.once("close", apiMetrics.startRequest());
      done();
    },

    onResponse: (request: FastifyRequest, reply: FastifyReply, done: HookHandlerDoneFunction) => {
      const responseBytes = Number(reply.getHeader("content-length"));
      apiMetrics.recordRequest({
        method: request.method,
        route: routeLabelOf(request),
        statusCode: reply.statusCode,
        durationSeconds: reply.elapsedTime / 1000,
        ...(Number.isFinite(responseBytes) && { responseBytes }),
      });
      done();
    },
  };
}

/**
 * The metrics hooks as a plugin whose encapsulation `fastify-plugin` removes, so the hooks are
 * added to the instance that registers it and reach every route registered after it, the
 * not-found handler included.
 */
export const metricsPlugin = fp<MetricsPluginOptions>(
  async (fastify, { apiMetrics }) => {
    const hooks = createMetricsMiddleware(apiMetrics);
    fastify.addHook("onRequest", hooks.onRequest);
    fastify.addHook("onResponse", hooks.onResponse);
  },
  { name: "api-http-metrics", fastify: "5.x" }
);
