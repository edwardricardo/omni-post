// @ts-check
/**
 * @file findings.mjs
 * @description What the gate reports: one finding per thing nothing uses, in six groups.
 *
 *   - `code`: a declaration no deployable reaches, that nothing names (`no-ref`), only a test names
 *     (`test-only`) or only unreached code names (`dead-chain`). A member of an unreached container
 *     is a finding of its own, so one added to it is seen. A constant whose type reached code reads
 *     is left out with its keys: its value never runs and its shape is in use.
 *   - `route-caller`: a route whose callers nothing reaches, or whose path is called with other
 *     methods only.
 *   - `route-unnamed`: a route no portal, UI package or worker names, or only their tests do.
 *   - `event`: a domain event nothing constructs or nothing subscribes to.
 *   - `wiring`: a container token no code registers, nothing reads or only unreached code reads; a
 *     command with no handler.
 *   - `env`: an environment variable read by name that no validated module declares, once per
 *     file.
 *
 *   A finding carries no line in its identity, so an edit elsewhere in a file moves nothing.
 * @layer infrastructure
 */
import { byCodeUnit } from "../lib/record-helpers.mjs";

/** @typedef {import("./symbol-graph.mjs").Node} Node */
/** @typedef {import("./sweep.mjs").Sweep} Sweep */
/** @typedef {import("./declared-names.mjs").DeclaredNames} DeclaredNames */
/** @typedef {import("./declared-names.mjs").Place} Place */

/** @typedef {"code" | "route-caller" | "route-unnamed" | "event" | "wiring" | "env"} Group */

/**
 * @typedef {object} Finding
 * @property {Group} group
 * @property {string} file
 * @property {string} key The thing's name, with its container's when it has one.
 * @property {string} state Why it counts as unused.
 * @property {number} line Where it is today; no part of its identity.
 */

/**
 * @typedef {object} Route
 * @property {string} method
 * @property {string} path
 * @property {string} file
 * @property {number} line
 * @property {string} class
 */

/** The groups, in the order they are printed. */
export const GROUPS = Object.freeze(
  /** @type {const} */ (["code", "route-caller", "route-unnamed", "event", "wiring", "env"])
);

const CODE_STATES = new Set(["no-ref", "test-only", "dead-chain"]);

/** @type {Readonly<Record<string, { group: Group, state: string }>>} */
const ROUTE_CLASSES = Object.freeze({
  "DEAD-CALLER": { group: "route-caller", state: "only unreached code calls it" },
  "METHOD-UNCALLED": { group: "route-caller", state: "its path is called with other methods only" },
  UNNAMED: { group: "route-unnamed", state: "no screen or worker names it" },
  "TEST-ONLY": { group: "route-unnamed", state: "only tests name it" },
});

/**
 * @description Says whether a place is code a deployable runs: the innermost declaration around it
 *   is not one the sweep left unreached, and a place in no declaration is in a module it loads.
 * @param {readonly Node[]} nodes
 * @param {Sweep} sweep
 * @returns {(place: Place) => boolean}
 */
function reachedPlaces(nodes, sweep) {
  /** @type {Map<string, Node[]>} */
  const byFile = new Map();
  /** @type {Set<string>} */
  const loaded = new Set();
  for (const node of nodes) {
    if (node.kind === "module" && sweep.runs(node.id)) loaded.add(node.file);
    if (node.kind !== "module") byFile.set(node.file, [...(byFile.get(node.file) ?? []), node]);
  }
  return ({ file, line }) => {
    const around = (byFile.get(file) ?? [])
      .filter((node) => node.line <= line && line < node.line + node.lines)
      .sort((left, right) => left.lines - right.lines);
    const [innermost] = around;
    return innermost === undefined ? loaded.has(file) : !sweep.dead.has(innermost.id);
  };
}

/**
 * @param {readonly Node[]} nodes
 * @param {Sweep} sweep
 * @returns {Finding[]}
 */
function codeFindings(nodes, sweep) {
  /** @param {Node} node */
  const typeInUse = (node) => node.kind === "const" && sweep.dead.get(node.id) === "type-only";
  return [...sweep.dead].flatMap(([id, state]) => {
    const node = nodes[id];
    if (node === undefined || !CODE_STATES.has(state)) return [];
    const container = node.container === null ? undefined : nodes[node.container];
    if (node.kind === "key" && container !== undefined && typeInUse(container)) return [];
    const key = container === undefined ? node.name : `${container.name}.${node.name}`;
    return [{ group: "code", file: node.file, key, state, line: node.line }];
  });
}

/**
 * @param {readonly Route[]} routes
 * @returns {Finding[]}
 */
function routeFindings(routes) {
  return routes.flatMap(({ method, path, file, line, class: name }) => {
    const reported = ROUTE_CLASSES[name];
    return reported === undefined ? [] : [{ ...reported, file, key: `${method} ${path}`, line }];
  });
}

/**
 * @param {DeclaredNames} names
 * @param {readonly Node[]} nodes
 * @param {Sweep} sweep
 * @param {(place: Place) => boolean} reached
 * @returns {Finding[]}
 */
function eventFindings(names, nodes, sweep, reached) {
  const subscribed = new Set(names.subscriptions.filter(reached).map(({ name }) => name));
  const unbuilt = new Set(
    nodes
      .filter((node) => node.kind === "class" && sweep.dead.has(node.id))
      .map((node) => `${node.file} ${node.name}`)
  );
  return names.events.flatMap(({ name, type, file, line }) => {
    const states = [
      ...(unbuilt.has(`${file} ${name}`) ? ["nothing constructs it"] : []),
      ...(subscribed.has(type) ? [] : ["nothing subscribes to it"]),
    ];
    if (states.length === 0) return [];
    return [{ group: "event", file, key: name, state: states.join("; "), line }];
  });
}

/**
 * @param {DeclaredNames} names
 * @param {(place: Place) => boolean} reached
 * @returns {Finding[]}
 */
function tokenFindings(names, reached) {
  const registered = new Set(names.registrations.map(({ name }) => name));
  return names.tokens.flatMap(({ name, file, line }) => {
    const reads = names.tokenReads.filter((read) => read.name === name);
    const state = !registered.has(name)
      ? "no code registers it"
      : reads.length === 0
        ? "nothing reads it"
        : reads.some(reached)
          ? undefined
          : "only unreached code reads it";
    return state === undefined
      ? []
      : [{ group: "wiring", file, key: `TOKENS.${name}`, state, line }];
  });
}

/**
 * @param {DeclaredNames} names
 * @param {(place: Place) => boolean} reached
 * @returns {Finding[]}
 */
function commandFindings(names, reached) {
  const handled = new Set(names.commandHandlers.filter(reached).map(({ name }) => name));
  return names.commands
    .filter(({ name }) => !handled.has(name))
    .map(({ name, file, line }) => ({
      group: "wiring",
      file,
      key: `command ${name}`,
      state: "no handler is registered for it",
      line,
    }));
}

/**
 * @param {DeclaredNames} names
 * @returns {Finding[]}
 */
function variableFindings({ variables, variableReads }) {
  /** @type {Set<string>} */
  const seen = new Set();
  return variableReads
    .filter(({ name, file }) => {
      const known = variables.has(name) || seen.has(`${file} ${name}`);
      seen.add(`${file} ${name}`);
      return !known;
    })
    .map(({ name, file, line }) => ({
      group: "env",
      file,
      key: name,
      state: "no validated module declares it",
      line,
    }));
}

/**
 * @description Joins the detectors into one list, sorted, each with an identity of its own: the second
 *   thing of one name in a file carries `#2`, so it cannot hide behind the first.
 * @param {{ nodes: readonly Node[], sweep: Sweep, routes: readonly Route[],
 *   names: DeclaredNames }} readings What the detectors read.
 * @returns {Finding[]} The findings, by group, file and key.
 */
export function findUnused({ nodes, sweep, routes, names }) {
  const reached = reachedPlaces(nodes, sweep);
  const all = [
    ...codeFindings(nodes, sweep),
    ...routeFindings(routes),
    ...eventFindings(names, nodes, sweep, reached),
    ...tokenFindings(names, reached),
    ...commandFindings(names, reached),
    ...variableFindings(names),
  ];
  all.sort(
    (left, right) => byCodeUnit(identityOf(left), identityOf(right)) || left.line - right.line
  );
  /** @type {Map<string, number>} */
  const seen = new Map();
  return all.map((finding) => {
    const identity = identityOf(finding);
    const nth = (seen.get(identity) ?? 0) + 1;
    seen.set(identity, nth);
    return nth === 1 ? finding : { ...finding, key: `${finding.key} #${String(nth)}` };
  });
}

/**
 * @description What makes a finding the same one from a run to the next.
 * @param {{ group: string, file: string, key: string }} finding
 * @returns {string} Its group, file and key.
 */
export function identityOf({ group, file, key }) {
  return `${group} ${file} ${key}`;
}
