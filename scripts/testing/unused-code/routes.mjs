// @ts-check
/**
 * @file routes.mjs
 * @description The API's routes and who calls them, read from source: the routes detector of the
 *   unused-code gate. The registrations of `apps/api` are held against the committed route table, and
 *   every place the portals, the UI package and the workers name a path is held against the routes.
 *
 *   Classes:
 *   - `LIVE`: a request production reaches uses the route's path and method.
 *   - `LIVE-WEAK`: production reaches a call of the path, whose method cannot be read or which may
 *     be no request.
 *   - `METHOD-UNCALLED`: production calls the path with other methods only.
 *   - `DEAD-CALLER`: only production code no deployable reaches calls it.
 *   - `TEST-ONLY`: only tests, stories or tooling name it.
 *   - `UNNAMED`: nothing names it.
 *
 *   A route an outside system calls gets the class its callers here give it: declaring such a route
 *   is the gate's own list, not a reading of the source.
 *
 *   What could not be read is in `errors`, and the two readings that must agree, the source and the
 *   table, give `tableMismatch`: with either one, the classes describe less than the API serves.
 * @layer infrastructure
 */
import { readProxyPrefixes } from "./routes/addresses.mjs";
import { readCallSites } from "./routes/callers.mjs";
import { classify, withReach } from "./routes/classes.mjs";
import { startReading } from "./routes/parameters.mjs";
import { showHoles } from "./routes/pattern.mjs";
import { readRoutes } from "./routes/registrations.mjs";

/** @typedef {import("./program.mjs").TreeProgram} TreeProgram */
/** @typedef {import("./routes/registrations.mjs").RegisteredRoute} RegisteredRoute */
/** @typedef {import("./routes/classes.mjs").GraphNode} GraphNode */
/** @typedef {import("./routes/classes.mjs").RouteClass} RouteClass */

/**
 * @typedef {object} ClassifiedRoute
 * @property {string} method - The method, `ALL` for a route of every method.
 * @property {string} path - The path as the route table writes it.
 * @property {string} file - The file that registers it.
 * @property {number} line - The line of the registration.
 * @property {string} handler - Where the handler is, `file:first-last`.
 * @property {RouteClass} class - Who calls it.
 * @property {string} evidence - The first calls that give the class; empty when there are none.
 */

/**
 * @typedef {object} TableMismatch A path only one of the two readings holds.
 * @property {"static-not-in-table" | "table-not-found-statically"} what - Which side lacks it.
 * @property {string} method - The method; empty for a path only the table holds.
 * @property {string} path - The path.
 * @property {string} site - The registration, `file:line`; empty for a path only the table holds.
 */

/**
 * @typedef {object} UnmatchedCall A request production makes that no route answers.
 * @property {string} file - The file.
 * @property {number} line - The line.
 * @property {string} method - The methods it uses, `*` when unknown.
 * @property {string} callee - The call that takes the path.
 * @property {string} pattern - The path, `${?}` for each piece nothing read.
 */

/**
 * @description Classifies every route of the API by who calls it.
 * @param {object} input - What to read.
 * @param {TreeProgram} input.program - The program of the tree.
 * @param {readonly GraphNode[]} input.nodes - The graph's nodes.
 * @param {ReadonlyMap<number, string>} input.deadLabels - The sweep's label of each production node
 *   no deployable reaches.
 * @param {readonly string[]} input.routeTable - The paths of `apps/api/route-table.json`.
 * @returns {{ routes: ClassifiedRoute[], tableMismatch: TableMismatch[], unmatchedCalls:
 *   UnmatchedCall[], errors: string[] }} The routes by path and method, the paths the source and the
 *   table disagree on, the live requests no route answers, and what could not be read.
 */
export function classifyRoutes({ program, nodes, deadLabels, routeTable }) {
  const reading = startReading(program.checker, program.repoFiles);
  const { routes, errors } = readRoutes(program, reading);
  const proxyPrefixes = readProxyPrefixes(program, reading);
  const sites = withReach(readCallSites(program, reading, proxyPrefixes), nodes, deadLabels);
  const { classes, unanswered } = classify(routes, sites);
  return {
    routes: [...classes]
      .toSorted(([a], [b]) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method))
      .map(([{ method, path, file, line, handler }, given]) => ({
        method,
        path: showHoles(path),
        file,
        line,
        handler,
        ...given,
      })),
    tableMismatch: compareWithTable(routes, routeTable),
    unmatchedCalls: unanswered.map(({ file, line, methods, callee, path }) => ({
      file,
      line,
      method: methods.join("|"),
      callee,
      pattern: showHoles(path),
    })),
    errors: [
      ...errors,
      ...(proxyPrefixes.length > 0
        ? []
        : ["no proxy prefix was found in the portals' HTTP clients, so no call can be read"]),
    ],
  };
}

/**
 * @description The paths only the source or only the table holds. A hidden route is expected in the
 *   source alone, because the table is what the API describes of itself.
 * @param {readonly RegisteredRoute[]} routes - The routes the source registers.
 * @param {readonly string[]} routeTable - The table's paths.
 * @returns {TableMismatch[]} The mismatches, the source's first.
 */
function compareWithTable(routes, routeTable) {
  const inTable = new Set(routeTable);
  const inSource = new Set(routes.map(({ path }) => path));
  return [
    ...routes
      .filter(({ path, hidden }) => !hidden && !inTable.has(path))
      .map(({ method, path, file, line }) => ({
        what: /** @type {const} */ ("static-not-in-table"),
        method,
        path: showHoles(path),
        site: `${file}:${line}`,
      })),
    ...routeTable
      .filter((path) => !inSource.has(path))
      .map((path) => ({
        what: /** @type {const} */ ("table-not-found-statically"),
        method: "",
        path,
        site: "",
      })),
  ];
}
