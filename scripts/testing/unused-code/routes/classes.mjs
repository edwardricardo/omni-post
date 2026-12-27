// @ts-check
/**
 * @file classes.mjs
 * @description Gives each route its class from the calls that name it. A call reaches a route the
 *   way the router would answer it: segment by segment, with a fixed segment before a parameter.
 *   What the call is worth depends on the innermost declaration around it: production code that a
 *   deployable reaches, production code none reaches, or a test.
 * @layer infrastructure
 */
import { isDeployed } from "../graph/file-categories.mjs";
import { groupBy } from "./grouping.mjs";
import { areKnown } from "./methods.mjs";
import { HOLE } from "./pattern.mjs";

/** @typedef {import("./registrations.mjs").RegisteredRoute} RegisteredRoute */
/** @typedef {import("./callers.mjs").CallSite} CallSite */

/**
 * @typedef {object} GraphNode The part of a node of the graph the reach of a call needs.
 * @property {number} id - The node's id.
 * @property {string} kind - `module` for a file's own node.
 * @property {string} cat - The category of its file.
 * @property {string} file - The file.
 * @property {number} line - The first line.
 * @property {number} lines - How many lines it takes.
 */

/**
 * @typedef {"LIVE" | "LIVE-WEAK" | "METHOD-UNCALLED" | "DEAD-CALLER" | "TEST-ONLY" | "UNNAMED"
 *   } RouteClass
 */

/** @typedef {CallSite & { state: string }} ReachedSite A call with how it is reached: `live`,
 *    `dead:<label>`, `test`, or `none` when the graph holds nothing there. */

/** How many calls the evidence of a class shows. */
const MAX_EVIDENCE = 3;
const LIVE = "live";

/**
 * @description How each call is reached.
 * @param {readonly CallSite[]} sites - The calls.
 * @param {readonly GraphNode[]} nodes - The graph's nodes.
 * @param {ReadonlyMap<number, string>} deadLabels - The label of each unreached production node.
 * @returns {ReachedSite[]} The calls with their state.
 */
export function withReach(sites, nodes, deadLabels) {
  const nodesOf = groupBy(nodes, ({ file }) => file);
  return sites.map((site) => {
    const node = innermostNode(nodesOf.get(site.file) ?? [], site.line);
    return { ...site, state: stateOf(node, deadLabels) };
  });
}

/**
 * @param {GraphNode | undefined} node
 * @param {ReadonlyMap<number, string>} deadLabels
 * @returns {string}
 */
function stateOf(node, deadLabels) {
  if (!node) return "none";
  if (!isDeployed(node.cat)) return "test";
  const label = deadLabels.get(node.id);
  return label === undefined ? LIVE : `dead:${label}`;
}

/**
 * @param {readonly GraphNode[]} nodes The nodes of one file.
 * @param {number} line
 * @returns {GraphNode | undefined} The shortest declaration around the line, the later of two of one
 *   length, or the file's own node when none is.
 */
function innermostNode(nodes, line) {
  const around = nodes.filter(
    (node) => node.kind !== "module" && line >= node.line && line < node.line + node.lines
  );
  const [first, ...others] = around;
  if (!first) return nodes.find(({ kind }) => kind === "module");
  return others.reduce(
    (best, node) =>
      node.lines < best.lines || (node.lines === best.lines && node.line > best.line) ? node : best,
    first
  );
}

/**
 * @description The class of each route and the calls that show it.
 * @param {readonly RegisteredRoute[]} routes - The routes.
 * @param {readonly ReachedSite[]} sites - The calls.
 * @returns {{ classes: Map<RegisteredRoute, { class: RouteClass, evidence: string }>,
 *   unanswered: ReachedSite[] }} The classes, and the live requests no route answers.
 */
export function classify(routes, sites) {
  /** @type {Map<RegisteredRoute, ReachedSite[]>} */
  const sitesOf = new Map(routes.map((route) => [route, []]));
  /** @type {ReachedSite[]} */
  const unanswered = [];
  const matchers = routes.map((route) => ({ route, segments: segmentsOf(route.path) }));
  for (const site of sites) {
    const answering = answeringRoutes(matchers, site);
    for (const route of answering) sitesOf.get(route)?.push(site);
    if (answering.length === 0 && site.isRequest && site.state === LIVE) unanswered.push(site);
  }
  const livePaths = new Set(
    [...sitesOf].flatMap(([{ path }, named]) => (named.some(isLive) ? [path] : []))
  );
  return {
    classes: new Map(
      [...sitesOf].map(([route, named]) => [route, classOf(named, livePaths.has(route.path))])
    ),
    unanswered,
  };
}

/**
 * @param {ReachedSite} site
 * @returns {boolean}
 */
const isLive = ({ state }) => state === LIVE;

/**
 * @param {readonly ReachedSite[]} sites The calls that name the route.
 * @param {boolean} isPathCalled Whether a live call names the path with any method.
 * @returns {{ class: RouteClass, evidence: string }}
 */
function classOf(sites, isPathCalled) {
  const live = sites.filter(isLive);
  const exact = live.filter(({ isRequest, methods }) => isRequest && areKnown(methods));
  if (exact.length > 0) return { class: "LIVE", evidence: evidenceOf(exact) };
  if (live.length > 0) return { class: "LIVE-WEAK", evidence: evidenceOf(live) };
  const dead = sites.filter(({ state }) => state.startsWith("dead:"));
  const evidence = evidenceOf(dead.length > 0 ? dead : sites);
  if (isPathCalled) return { class: "METHOD-UNCALLED", evidence };
  if (dead.length > 0) return { class: "DEAD-CALLER", evidence };
  return { class: sites.length > 0 ? "TEST-ONLY" : "UNNAMED", evidence };
}

/**
 * @param {readonly ReachedSite[]} sites
 * @returns {string} The first calls, each with its methods when known and its state when not live.
 */
const evidenceOf = (sites) =>
  sites
    .slice(0, MAX_EVIDENCE)
    .map(({ file, line, methods, state }) => {
      const method = areKnown(methods) ? `[${methods.join("|")}]` : "";
      return `${file}:${line}${method}${state === LIVE ? "" : `{${state}}`}`;
    })
    .join(" ");

/**
 * @param {string} path
 * @returns {string[]}
 */
const segmentsOf = (path) => path.split("/").slice(1);

/**
 * @param {string} segment
 * @returns {boolean} Whether a route's segment is a parameter.
 */
const isParameter = (segment) => /^\{.+\}$/.test(segment);

/**
 * @description The routes a call reaches. For one method the router prefers a fixed segment to a
 *   parameter, so among the routes that match only the most specific of each method count; a
 *   segment with a hole may be either and prefers none.
 * @param {readonly { route: RegisteredRoute, segments: readonly string[] }[]} matchers - The routes.
 * @param {CallSite} site - The call.
 * @returns {RegisteredRoute[]} The routes.
 */
function answeringRoutes(matchers, { path, methods, isRequest }) {
  const called = segmentsOf(path);
  const patterns = called.map(patternOf);
  const isMethodKnown = isRequest && areKnown(methods);
  const candidates = matchers
    .filter(({ route }) => !isMethodKnown || answersMethod(route.method, methods))
    .filter(({ route, segments }) => matches(route.path, segments, path, called, patterns))
    .map(({ route, segments }) => ({
      route,
      fixed: segments.filter(
        (segment, index) => !isParameter(segment) && !called[index]?.includes(HOLE)
      ).length,
    }));
  /** @type {Map<string, number>} */
  const most = new Map();
  for (const { route, fixed } of candidates) {
    most.set(route.method, Math.max(most.get(route.method) ?? 0, fixed));
  }
  return candidates
    .filter(({ route, fixed }) => fixed === most.get(route.method))
    .map(({ route }) => route);
}

/**
 * @param {string} method The route's method.
 * @param {readonly string[]} methods The methods of the call.
 * @returns {boolean}
 */
const answersMethod = (method, methods) =>
  methods.includes(method) || method === "ALL" || (method === "HEAD" && methods.includes("GET"));

/**
 * @param {string} segment A segment of a call, with its holes.
 * @returns {RegExp} What it matches.
 */
function patternOf(segment) {
  const pieces = segment.split(HOLE).map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${pieces.join(".*")}$`);
}

/**
 * @param {string} routePath
 * @param {readonly string[]} segments The route's segments.
 * @param {string} path The call's path.
 * @param {readonly string[]} called The call's segments.
 * @param {readonly RegExp[]} patterns What each of them matches.
 * @returns {boolean} Whether the call names the route.
 */
function matches(routePath, segments, path, called, patterns) {
  if (routePath === "/") return path === "/";
  // A call with no literal text, as a forwarding proxy makes, names no route.
  if (path.replaceAll(HOLE, "").replaceAll("/", "") === "") return false;
  // The same count of segments: a hole never stands for several.
  if (segments.length !== called.length) return false;
  return segments.every((segment, index) =>
    isParameter(segment) ? called[index] !== "" : patterns[index]?.test(segment)
  );
}
