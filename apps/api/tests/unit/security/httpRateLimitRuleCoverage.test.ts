/**
 * @file httpRateLimitRuleCoverage.test.ts
 * @description Holds the HTTP rate-limit rule tables to the routes the API
 *              registers: every rule selects at least one registered route
 *              pattern, and no rule loses every pattern it selects to an earlier
 *              rule. A rule that fails either check caps nothing while it reads
 *              as protection.
 *
 *              The route table is the committed projection of the OpenAPI
 *              document of `createApp()` (`apps/api/route-table.json`), which the
 *              route-table drift gate in CI regenerates from the booted app and
 *              compares with the committed copy. Booting the app here
 *              is not hermetic: building it opens Redis connections and
 *              schedules a database probe. The projection omits the routes the
 *              OpenAPI spec hides (the API reference under `/docs`), so a rule
 *              that names only such a route reads as dead here, which fails
 *              toward red.
 * @layer infrastructure
 */

import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { ROUTE_TABLE_PATH } from "../../../scripts/lib/openApiDocument.js";
import {
  EXPENSIVE_ENDPOINT_RULES,
  RateLimitConfigs,
  STANDARD_ROUTE_RULES,
  selectHttpRateLimitRule,
  type HttpRateLimitRule,
} from "../../../src/security/httpRateLimitPreHandler.js";

/** The rules in the order `createApp()` hands them to the preHandler. */
const RULES: readonly HttpRateLimitRule[] = [...STANDARD_ROUTE_RULES, ...EXPENSIVE_ENDPOINT_RULES];

/**
 * @function readRouteTable
 * @description Reads the committed route table and counts every entry it holds in any shape, so
 *   a table that is not an array of path strings shows up as a parsed count below the declared one
 *   rather than as a shorter route table that makes live rules read as dead.
 * @returns The entries that are path strings and the number of entries the table declares.
 */
function readRouteTable(): { readonly parsed: readonly string[]; readonly declared: number } {
  const table: unknown = JSON.parse(readFileSync(ROUTE_TABLE_PATH, "utf8"));
  const entries: readonly unknown[] = Array.isArray(table) ? table : [];
  return {
    parsed: entries.filter((entry): entry is string => typeof entry === "string"),
    declared: entries.length,
  };
}

const URLS = readRouteTable();

/**
 * Each OpenAPI `{name}` parameter rewritten to the `:name` form Fastify reports in
 * `req.routeOptions.url`, which is the string the rules are matched against.
 */
const ROUTES: readonly string[] = [
  ...new Set(URLS.parsed.map((url) => url.replace(/\{(\w+)\}/g, ":$1"))),
].sort();

function label(rule: HttpRateLimitRule): string {
  const preset = Object.entries(RateLimitConfigs).find(([, config]) => config === rule.config);
  return `#${RULES.indexOf(rule)} ${rule.path} ${preset?.[0] ?? "unnamed preset"}`;
}

function routesSelectedBy(rule: HttpRateLimitRule): readonly string[] {
  return ROUTES.filter((route) => selectHttpRateLimitRule(route, [rule]) === rule);
}

/** The earlier rules that take every route `rule` selects; empty when it governs one, or selects none. */
function rulesShadowing(rule: HttpRateLimitRule): readonly string[] {
  const selected = routesSelectedBy(rule);
  if (selected.some((route) => selectHttpRateLimitRule(route, RULES) === rule)) return [];
  const winners = selected.map((route) => selectHttpRateLimitRule(route, RULES));
  return [...new Set(winners.map((winner) => (winner === undefined ? "none" : label(winner))))];
}

const CASES: ReadonlyArray<[string, HttpRateLimitRule]> = RULES.map((rule) => [label(rule), rule]);

describe("HTTP rate-limit rules against the registered routes", () => {
  it("returns a non-empty table of route patterns from the committed route table", () => {
    expect(URLS.parsed).toHaveLength(URLS.declared);
    expect(ROUTES.length).toBeGreaterThan(0);
    expect(ROUTES.filter((route) => !route.startsWith("/"))).toEqual([]);
  });

  it.each(CASES)("returns at least one registered route selected by rule %s", (_label, rule) => {
    expect(routesSelectedBy(rule)).not.toEqual([]);
  });

  it.each(CASES)(
    "returns no earlier rule taking every route selected by rule %s",
    (_label, rule) => {
      expect(rulesShadowing(rule)).toEqual([]);
    }
  );
});
