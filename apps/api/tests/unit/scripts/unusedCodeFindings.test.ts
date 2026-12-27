/**
 * @file unusedCodeFindings.test.ts
 * @description Pins `scripts/testing/unused-code/findings.mjs`: what each group reports, and what it
 *   leaves out, from readings each case writes by hand.
 * @layer infrastructure
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./unusedCodeTree.test-helpers.js";

interface Finding {
  readonly group: string;
  readonly file: string;
  readonly key: string;
  readonly state: string;
  readonly line: number;
}
type FindUnused = (readings: {
  nodes: readonly unknown[];
  sweep: unknown;
  routes: readonly unknown[];
  names: unknown;
}) => Finding[];

const { findUnused } = (await import(
  path.join(REPO_ROOT, "scripts/testing/unused-code/findings.mjs")
)) as { findUnused: FindUnused };

const FILE = "apps/api/src/one.ts";
/** A module no deployable loads. */
const UNLOADED = "apps/api/src/unloaded.ts";
const TYPES = "apps/api/src/infrastructure/container/types.ts";

interface PlantedNode {
  readonly name: string;
  readonly kind?: string;
  readonly line?: number;
  readonly lines?: number;
  readonly container?: number | null;
  readonly file?: string;
  /** The sweep's label; a node with none is reached. */
  readonly dead?: string;
}

/** The readings of a tree that holds these declarations and names and nothing else. */
const makeReadings = (
  over: {
    readonly nodes?: readonly PlantedNode[];
    readonly routes?: readonly string[];
    readonly names?: Readonly<Record<string, unknown>>;
  } = {}
): Parameters<FindUnused>[0] => {
  const planted = over.nodes ?? [];
  const loaded: PlantedNode = { name: "one.ts", kind: "module", lines: 0 };
  const nodes = [...planted, loaded].map(({ dead: _dead, ...node }, id) => ({
    id,
    kind: "function",
    cat: "prod",
    file: FILE,
    line: id + 1,
    lines: 1,
    container: null,
    exported: true,
    flags: new Set<string>(),
    ...node,
  }));
  const dead = new Map(
    planted.flatMap((node, id) => (node.dead === undefined ? [] : [[id, node.dead] as const]))
  );
  return {
    nodes,
    sweep: {
      dead,
      runs: (id: number) => !dead.has(id) && nodes[id]?.file !== UNLOADED,
      roots: 1,
      errors: [],
    },
    routes: (over.routes ?? []).map((name) => ({
      method: "GET",
      path: `/${name}`,
      file: FILE,
      line: 3,
      class: name,
    })),
    names: {
      tokens: [],
      registrations: [],
      tokenReads: [],
      events: [],
      subscriptions: [],
      commands: [],
      commandHandlers: [],
      variables: new Set<string>(),
      variableReads: [],
      errors: [],
      ...over.names,
    },
  };
};
const shown = (findings: readonly Finding[]): string[] =>
  findings.map(({ group, key, state }) => `${group} | ${key} | ${state}`);
const at = (name: string, line = 1, file = FILE): { name: string; file: string; line: number } => ({
  name,
  file,
  line,
});

describe("findUnused, code", () => {
  it("returns the three unreached states and no other label", () => {
    const labels = [
      "no-ref",
      "test-only",
      "dead-chain",
      "type-only",
      "port-bypassed",
      "operation",
      "tooling-only",
      "tooling-and-test",
      "named-by-live-code",
    ];
    const nodes = labels.map((dead) => ({ name: `is-${dead}`, dead }));
    expect(shown(findUnused(makeReadings({ nodes: [...nodes, { name: "reached" }] })))).toEqual([
      "code | is-dead-chain | dead-chain",
      "code | is-no-ref | no-ref",
      "code | is-test-only | test-only",
    ]);
  });

  it("returns a member under its container's name, the unreached container included", () => {
    const nodes = [
      { name: "Store", kind: "class", dead: "no-ref" },
      { name: "save", kind: "method", container: 0, dead: "no-ref" },
    ];
    expect(shown(findUnused(makeReadings({ nodes })))).toEqual([
      "code | Store | no-ref",
      "code | Store.save | no-ref",
    ]);
  });

  it("returns no key when reached code reads the type of its constant", () => {
    const nodes = [
      { name: "TABLE", kind: "const", dead: "type-only" },
      { name: "first", kind: "key", container: 0, dead: "no-ref" },
    ];
    expect(findUnused(makeReadings({ nodes }))).toEqual([]);
  });

  it("returns the key and its constant when nothing names either", () => {
    const nodes = [
      { name: "TABLE", kind: "const", dead: "no-ref" },
      { name: "first", kind: "key", container: 0, dead: "no-ref" },
    ];
    expect(shown(findUnused(makeReadings({ nodes })))).toEqual([
      "code | TABLE | no-ref",
      "code | TABLE.first | no-ref",
    ]);
  });

  it("returns a numbered key when a file holds two unused things of one name", () => {
    const nodes = [
      { name: "helper", line: 9, dead: "no-ref" },
      { name: "helper", line: 2, dead: "test-only" },
    ];
    expect(findUnused(makeReadings({ nodes })).map(({ key, line }) => [key, line])).toEqual([
      ["helper", 2],
      ["helper #2", 9],
    ]);
  });
});

describe("findUnused, routes", () => {
  it("returns the four classes with no live caller and leaves the live ones out", () => {
    const routes = ["LIVE", "LIVE-WEAK", "DEAD-CALLER", "METHOD-UNCALLED", "UNNAMED", "TEST-ONLY"];
    expect(shown(findUnused(makeReadings({ routes })))).toEqual([
      "route-caller | GET /DEAD-CALLER | only unreached code calls it",
      "route-caller | GET /METHOD-UNCALLED | its path is called with other methods only",
      "route-unnamed | GET /TEST-ONLY | only tests name it",
      "route-unnamed | GET /UNNAMED | no screen or worker names it",
    ]);
  });
});

describe("findUnused, events", () => {
  const event = { ...at("PostSent"), type: "PostSent" };

  it("returns nothing when reached code builds the event and subscribes to it", () => {
    const nodes = [{ name: "PostSent", kind: "class" }];
    const names = { events: [event], subscriptions: [at("PostSent")] };
    expect(findUnused(makeReadings({ nodes, names }))).toEqual([]);
  });

  it("returns one finding with both states when nothing builds or hears the event", () => {
    const nodes = [{ name: "PostSent", kind: "class", dead: "type-only" }];
    expect(shown(findUnused(makeReadings({ nodes, names: { events: [event] } })))).toEqual([
      "event | PostSent | nothing constructs it; nothing subscribes to it",
    ]);
  });

  it("returns the event when only unreached code subscribes to it", () => {
    const nodes = [
      { name: "PostSent", kind: "class" },
      { name: "wire", line: 20, dead: "type-only" },
    ];
    const names = { events: [event], subscriptions: [at("PostSent", 20)] };
    expect(shown(findUnused(makeReadings({ nodes, names })))).toEqual([
      "event | PostSent | nothing subscribes to it",
    ]);
  });
});

describe("findUnused, wiring", () => {
  const tokens = [at("Clock", 1, TYPES)];

  it("returns nothing when a registered token is read by reached code", () => {
    const names = {
      tokens,
      registrations: [at("Clock", 5)],
      tokenReads: [at("Clock", 6)],
    };
    expect(findUnused(makeReadings({ names }))).toEqual([]);
  });

  it("returns nothing when reached code reads the token on the line after unreached code", () => {
    const nodes = [{ name: "inner", line: 19, lines: 2, dead: "no-ref" }];
    const names = {
      tokens,
      registrations: [at("Clock", 5)],
      tokenReads: [at("Clock", 20), at("Clock", 21)],
    };
    expect(shown(findUnused(makeReadings({ nodes, names })))).toEqual(["code | inner | no-ref"]);
  });

  it.each([
    ["no code registers it", { tokenReads: [at("Clock", 6)] }],
    ["nothing reads it", { registrations: [at("Clock", 5)], tokenReads: [at("Other", 6)] }],
    [
      "only unreached code reads it",
      { registrations: [at("Clock", 5)], tokenReads: [at("Clock", 20)] },
    ],
  ])("returns the token when %s", (state, reads) => {
    const nodes = [
      { name: "start", line: 1, lines: 30 },
      { name: "inner", line: 20, dead: "type-only" },
    ];
    expect(shown(findUnused(makeReadings({ nodes, names: { tokens, ...reads } })))).toEqual([
      `wiring | TOKENS.Clock | ${state}`,
    ]);
  });

  it("returns the token when only the top of a module nothing loads reads it", () => {
    const names = {
      tokens,
      registrations: [at("Clock", 5)],
      tokenReads: [at("Clock", 6, UNLOADED)],
    };
    const nodes = [{ name: "unloaded.ts", kind: "module", lines: 0, file: UNLOADED }];
    expect(shown(findUnused(makeReadings({ nodes, names })))).toEqual([
      "wiring | TOKENS.Clock | only unreached code reads it",
    ]);
  });

  it.each([
    ["nothing registers a handler for it", {}],
    ["another command is handled", { commandHandlers: [at("OTHER", 2)] }],
    ["only unreached code registers its handler", { commandHandlers: [at("SEND", 20)] }],
  ])("returns the command when %s", (_what, wiring) => {
    const nodes = [{ name: "wire", line: 20, dead: "type-only" }];
    const names = { commands: [at("SEND")], ...wiring };
    expect(shown(findUnused(makeReadings({ nodes, names })))).toEqual([
      "wiring | command SEND | no handler is registered for it",
    ]);
  });

  it("returns nothing when reached code registers a handler for the command", () => {
    const names = { commands: [at("SEND")], commandHandlers: [at("SEND", 3)] };
    expect(findUnused(makeReadings({ names }))).toEqual([]);
  });
});

describe("findUnused, env", () => {
  it("returns the variables no validated module declares, once per file", () => {
    const names = {
      variables: new Set(["DECLARED"]),
      variableReads: [at("DECLARED"), at("FLAG", 4), at("FLAG", 7), at("FLAG", 1, "b.ts")],
    };
    expect(findUnused(makeReadings({ names })).map(({ file, key }) => `${file} ${key}`)).toEqual([
      `${FILE} FLAG`,
      "b.ts FLAG",
    ]);
  });
});
