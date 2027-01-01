// @ts-check
/**
 * @file sweep.mjs
 * @description What the deployables reach in the symbol graph, and what they do not.
 *
 *   The marking starts from the production entry points: the two processes, the operator's
 *   two commands, and every file Next.js loads by its reserved name with what it exports. A test is never
 *   a root, so code only its test calls is not reached. The rules:
 *   - a reached node reaches its module and its container, and every target of its value and import
 *     edges. A reached port method reaches its container as a type and loads no module: a call
 *     through a type runs nothing of what declares it;
 *   - a type edge reaches its target as a type. A function, class or constant reached that way never
 *     runs, unless it is declared with `declare`, which has no value to run;
 *   - a container used as a whole or indexed with a computed key reaches all its members, never the
 *     members of an anonymous type literal written inside it;
 *   - a member that implements a reached member, and a key that fills a declared member a reached
 *     node reads, is reached once its own container is;
 *   - a member that implements something of a library, or whose name the language calls by itself
 *     (`toJSON`, `then`), is reached with its container;
 *   - a module augmentation in production code acts on the whole program, so it is a root.
 *   The marking enters no node outside the categories it is given: production loads neither a test
 *   nor a script, so an edge into a test double carries nothing.
 *
 *   A second marking adds the files the repository runs outside the deployables (a seed, a job): a
 *   node only that one reaches is labelled `operation`, in use and not by a deployable.
 * @layer infrastructure
 */

/** @typedef {import("./symbol-graph.mjs").Node} Node */
/** @typedef {import("./symbol-graph.mjs").Edge} Edge */

/**
 * @typedef {"operation" | "type-only" | "port-bypassed" | "dead-chain" | "tooling-only"
 *   | "tooling-and-test" | "test-only" | "named-by-live-code" | "no-ref"} DeadLabel
 */

/**
 * @typedef {object} Sweep
 * @property {Map<number, DeadLabel>} dead Each production node no deployable reaches, with why.
 * @property {(id: number) => boolean} runs Whether a deployable reaches the node as code that runs.
 * @property {number} roots The nodes the marking started from.
 * @property {string[]} errors An entry point the graph lacks.
 */

/**
 * @typedef {object} GraphIndex
 * @property {readonly Node[]} nodes
 * @property {Map<number, number[]>} members Container to its members, the anonymous ones aside.
 * @property {Map<number, Edge[]>} outgoing
 * @property {Map<number, Edge[]>} incoming
 * @property {Map<string, number>} modules File to its module node.
 */

/** The files a deployable starts from, each with what starts it. */
const PRODUCTION_ENTRIES = Object.freeze({
  "apps/api/src/index.ts": "the API image's command",
  "apps/api/src/cli/createFirstAdministrator.ts": "the API's create-first-admin:dist script",
  "apps/api/src/cli/turnOffIpAllowlist.ts": "the API's turn-off-ip-allowlist:dist script",
  "apps/workers/src/bootstrap.ts": "the workers image's command",
});

/** What Next.js loads from an `app/` directory by its reserved name. */
const NEXT_ROUTE_FILE =
  /^apps\/(admin|client)\/app\/(.*\/)?(page|layout|route|loading|error|not-found|global-not-found|template|default|global-error|forbidden|unauthorized|sitemap|robots|manifest|icon|apple-icon|opengraph-image|twitter-image)\.tsx?$/;

/** What Next.js and its plugins load from an application's root. */
const NEXT_ROOT_FILE =
  /^apps\/(admin|client)\/(proxy|middleware|instrumentation|instrumentation-client|global|i18n\/request|[a-z.-]+\.config)\.ts$/;

/** The members the language or the runtime calls with no reference in the code. */
const CALLED_BY_THE_LANGUAGE =
  /^(toJSON|toString|valueOf|then|catch|finally|inspect|next|return|throw|\[Symbol\..*\])$/;

/** The categories of code a deployable runs. */
export const PRODUCTION = Object.freeze(new Set(["prod", "infra", "next"]));

const DEPLOYABLE = new Set([...PRODUCTION, "decl"]);
const OPERATION = new Set([...DEPLOYABLE, "tooling"]);

/** The kinds that hold a value, so a type reference alone leaves them without a use. */
const VALUE_KINDS = new Set([
  "function",
  "class",
  "const",
  "method",
  "key",
  "enum",
  "enum-member",
  "namespace",
]);

/** The edges that name their target; `impl` and `fills` reach through a type and name nothing. */
const REFERENCES = new Set(["value", "type", "whole", "dyn"]);

/**
 * @param {Map<any, any[]>} map
 * @param {unknown} key
 * @param {unknown} value
 */
function push(map, key, value) {
  const held = map.get(key);
  if (held === undefined) map.set(key, [value]);
  else held.push(value);
}

/**
 * @param {{ nodes: readonly Node[], edges: readonly Edge[] }} graph
 * @returns {GraphIndex}
 */
function indexGraph({ nodes, edges }) {
  /** @type {GraphIndex} */
  const index = {
    nodes,
    members: new Map(),
    outgoing: new Map(),
    incoming: new Map(),
    modules: new Map(),
  };
  for (const node of nodes) {
    if (node.kind === "module") index.modules.set(node.file, node.id);
    if (node.container !== null && !node.flags.has("anon")) {
      push(index.members, node.container, node.id);
    }
  }
  for (const edge of edges) {
    push(index.outgoing, edge.src, edge);
    push(index.incoming, edge.dst, edge);
  }
  return index;
}

/**
 * @param {GraphIndex} index
 * @param {number} id
 * @returns {Node}
 */
function nodeOf(index, id) {
  const node = index.nodes[id];
  if (node === undefined || node.id !== id) throw new Error(`the graph has no node ${String(id)}`);
  return node;
}

/** One marking: what runs, and what is named as a type alone. */
class Marking {
  /**
   * @param {GraphIndex} index
   * @param {ReadonlySet<string>} categories The categories the marking may enter.
   */
  constructor(index, categories) {
    this.index = index;
    this.categories = categories;
    /** @type {Set<number>} */
    this.running = new Set();
    /** @type {Set<number>} */
    this.named = new Set();
    /** @type {Map<number, number[]>} Members reached before their container, by container. */
    this.waiting = new Map();
    /** @type {{ id: number, runs: boolean }[]} */
    this.pending = [];
  }

  /** @param {number} id */
  run(id) {
    if (this.running.has(id) || !this.categories.has(nodeOf(this.index, id).cat)) return;
    this.running.add(id);
    this.named.delete(id);
    this.pending.push({ id, runs: true });
  }

  /** @param {number} id */
  name(id) {
    if (this.running.has(id) || this.named.has(id)) return;
    if (!this.categories.has(nodeOf(this.index, id).cat)) return;
    this.named.add(id);
    this.pending.push({ id, runs: false });
  }

  /**
   * @param {Iterable<number>} roots
   * @returns {this}
   */
  from(roots) {
    for (const root of roots) this.run(root);
    for (let next = this.pending.pop(); next !== undefined; next = this.pending.pop()) {
      const node = nodeOf(this.index, next.id);
      if (next.runs) this.follow(node);
      else this.followType(node);
    }
    return this;
  }

  /** @param {Node} node */
  followType(node) {
    if (node.container !== null) this.name(node.container);
    for (const edge of this.index.outgoing.get(node.id) ?? []) {
      if (edge.kind === "type") this.name(edge.dst);
    }
  }

  /** @param {Node} node */
  follow(node) {
    this.followContainer(node);
    for (const member of this.waiting.get(node.id) ?? []) this.run(member);
    this.waiting.delete(node.id);
    if (node.kind === "class" || node.kind === "const") {
      for (const id of this.index.members.get(node.id) ?? []) {
        const member = nodeOf(this.index, id);
        if (member.flags.has("extern-impl") || CALLED_BY_THE_LANGUAGE.test(member.name)) {
          this.run(id);
        }
      }
    }
    for (const edge of this.index.outgoing.get(node.id) ?? []) this.followEdge(edge);
  }

  /** @param {Node} node */
  followContainer(node) {
    if (node.kind === "port-method") {
      if (node.container !== null) this.name(node.container);
      return;
    }
    if (node.kind !== "module") {
      const module = this.index.modules.get(node.file);
      if (module === undefined) throw new Error(`the graph has no module for ${node.file}`);
      this.run(module);
    }
    if (node.container !== null) this.run(node.container);
  }

  /** @param {Edge} edge */
  followEdge({ dst, kind }) {
    if (kind === "value" || kind === "import") this.run(dst);
    else if (kind === "type") this.name(dst);
    else if (kind === "whole" || kind === "dyn") {
      this.run(dst);
      for (const member of this.index.members.get(dst) ?? []) this.run(member);
    } else if (kind === "impl" || kind === "fills") {
      const { kind: target, container } = nodeOf(this.index, dst);
      if (target === "port-method" || container === null || this.running.has(container)) {
        this.run(dst);
      } else push(this.waiting, container, dst);
    }
  }
}

/**
 * @description What the framework calls of a file it loads by name: its exports, what it
 *   re-exports, and the members of both, because it reads an exported object whole.
 * @param {GraphIndex} index
 * @param {Node} module
 * @returns {number[]}
 */
function frameworkRoots(index, module) {
  const exported = index.nodes.filter(
    (node) => node.file === module.file && node.container === null && node.exported
  );
  const reexported = (index.outgoing.get(module.id) ?? []).filter(
    (edge) => edge.kind === "reexport"
  );
  const called = [...exported.map((node) => node.id), ...reexported.map((edge) => edge.dst)];
  return [module.id, ...called, ...called.flatMap((id) => index.members.get(id) ?? [])];
}

/**
 * @param {GraphIndex} index
 * @returns {{ roots: number[], errors: string[] }}
 */
function productionRoots(index) {
  const entries = Object.keys(PRODUCTION_ENTRIES);
  const roots = index.nodes.flatMap((node) => {
    if (node.cat === "decl") return [node.id];
    if (node.flags.has("augmentation") && PRODUCTION.has(node.cat)) return [node.id];
    if (node.kind !== "module") return [];
    if (entries.includes(node.file)) return [node.id];
    const loaded = NEXT_ROUTE_FILE.test(node.file) || NEXT_ROOT_FILE.test(node.file);
    return loaded ? frameworkRoots(index, node) : [];
  });
  const errors = entries
    .filter((file) => !index.modules.has(file))
    .map((file) => `the entry point ${file} is not in the graph`);
  return { roots, errors };
}

/**
 * @description Who refers to a node, its own members and its container aside.
 * @param {GraphIndex} index
 * @param {Node} node
 * @param {Marking} production
 * @returns {{ dead: boolean, tooling: boolean, test: boolean, live: boolean }}
 */
function referrersOf(index, node, production) {
  const seen = { dead: false, tooling: false, test: false, live: false };
  for (const { src, kind } of index.incoming.get(node.id) ?? []) {
    const source = nodeOf(index, src);
    if (!REFERENCES.has(kind) || source.container === node.id || src === node.container) continue;
    if (source.cat === "test") seen.test = true;
    else if (source.cat === "tooling") seen.tooling = true;
    else if (production.running.has(src) || production.named.has(src)) seen.live = true;
    else seen.dead = true;
  }
  return seen;
}

/** @param {Node} node */
const holdsAValue = (node) => VALUE_KINDS.has(node.kind) && !node.flags.has("ambient");

/**
 * @param {GraphIndex} index
 * @param {Node} node
 * @param {Marking} production
 * @param {Marking} operation
 * @returns {DeadLabel}
 */
function labelOf(index, node, production, operation) {
  const named = production.named.has(node.id);
  if (operation.running.has(node.id)) return "operation";
  if (!named && operation.named.has(node.id) && !holdsAValue(node)) return "operation";
  if (named) return "type-only";
  const implemented = (index.outgoing.get(node.id) ?? []).some(
    (edge) => edge.kind === "impl" && production.running.has(edge.dst)
  );
  if (node.kind === "port-method" && implemented) return "port-bypassed";
  const by = referrersOf(index, node, production);
  if (by.dead) return "dead-chain";
  if (by.tooling) return by.test ? "tooling-and-test" : "tooling-only";
  if (by.test) return "test-only";
  return by.live ? "named-by-live-code" : "no-ref";
}

/**
 * @description Marks what the deployables reach and labels every production node they do not.
 * @param {{ nodes: readonly Node[], edges: readonly Edge[] }} graph The symbol graph.
 * @param {readonly string[]} operationFiles The files the repository runs outside the deployables.
 * @returns {Sweep} The unreached nodes with their labels, and what runs.
 */
export function sweepGraph(graph, operationFiles) {
  const index = indexGraph(graph);
  const { roots, errors } = productionRoots(index);
  const production = new Marking(index, DEPLOYABLE).from(roots);
  // the marking enters no test, so a test that something runs is no root of it
  const operationRoots = operationFiles.flatMap((file) => index.modules.get(file) ?? []);
  const operation = new Marking(index, OPERATION).from([...roots, ...operationRoots]);
  /** @type {Map<number, DeadLabel>} */
  const dead = new Map();
  for (const node of index.nodes) {
    if (!PRODUCTION.has(node.cat) || node.kind === "module") continue;
    if (production.running.has(node.id)) continue;
    if (production.named.has(node.id) && !holdsAValue(node)) continue;
    dead.set(node.id, labelOf(index, node, production, operation));
  }
  return { dead, runs: (id) => production.running.has(id), roots: roots.length, errors };
}
