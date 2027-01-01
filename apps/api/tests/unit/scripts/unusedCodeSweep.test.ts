/**
 * @file unusedCodeSweep.test.ts
 * @description Pins `scripts/testing/unused-code/sweep.mjs`: what the deployables reach in a symbol
 *   graph and the label of what they do not. Each case writes the few nodes and edges its rule
 *   reads, so a rule that stops holding turns its own case red.
 * @layer infrastructure
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  type GraphEdge as Edge,
  type GraphNode as Node,
} from "./unusedCodeTree.test-helpers.js";

interface SweepModule {
  readonly sweepGraph: (
    graph: { nodes: readonly Node[]; edges: readonly Edge[] },
    operationFiles: readonly string[]
  ) => { dead: ReadonlyMap<number, string>; runs: (id: number) => boolean; errors: string[] };
}

const { sweepGraph } = (await import(
  path.join(REPO_ROOT, "scripts/testing/unused-code/sweep.mjs")
)) as SweepModule;

const ENTRY = "apps/api/src/index.ts";
const ENTRIES = [
  ENTRY,
  "apps/api/src/cli/createFirstAdministrator.ts",
  "apps/api/src/cli/turnOffIpAllowlist.ts",
  "apps/workers/src/bootstrap.ts",
];
const LIBRARY = "packages/shared/src/library.ts";

/** A graph under construction: every entry point is in it, and the library module is loaded. */
class PlantedGraph {
  readonly nodes: Node[] = [];
  readonly edges: Edge[] = [];
  readonly names = new Map<string, number>();

  constructor(entries: readonly string[] = ENTRIES) {
    for (const file of entries) this.module(file);
    this.module(LIBRARY);
  }

  module(file: string, cat = "prod"): this {
    return this.add(file, { kind: "module", file, cat });
  }

  add(name: string, over: Partial<Omit<Node, "flags">> & { flags?: readonly string[] } = {}): this {
    const { flags = [], ...rest } = over;
    const id = this.nodes.length;
    this.names.set(name, id);
    this.nodes.push({
      kind: "function",
      cat: "prod",
      file: LIBRARY,
      line: id + 1,
      lines: 1,
      name,
      container: null,
      exported: true,
      ...rest,
      id,
      flags: new Set(flags),
    });
    return this;
  }

  /** Adds a member of a declaration already planted. */
  member(name: string, container: string, over: Parameters<PlantedGraph["add"]>[1] = {}): this {
    return this.add(name, { kind: "method", container: this.id(container), ...over });
  }

  link(src: string, dst: string, kind = "value", ctx = ""): this {
    this.edges.push({ src: this.id(src), dst: this.id(dst), kind, ctx, count: 1, site: "" });
    return this;
  }

  id(name: string): number {
    const id = this.names.get(name);
    if (id === undefined) throw new Error(`no node ${name}`);
    return id;
  }

  /** The label of a node, or `live` when a deployable reaches it. */
  labelOf(name: string, operationFiles: readonly string[] = []): string {
    return sweepGraph(this, operationFiles).dead.get(this.id(name)) ?? "live";
  }
}

const planted = (): PlantedGraph => new PlantedGraph();

describe("sweepGraph", () => {
  it("returns live when an entry point refers to a function", () => {
    expect(planted().add("run").link(ENTRY, "run").labelOf("run")).toBe("live");
  });

  it("returns no-ref when nothing refers to a function", () => {
    expect(planted().add("alone").labelOf("alone")).toBe("no-ref");
  });

  it("returns test-only when only a test refers to a function", () => {
    const graph = planted().add("tested").module("a.test.ts", "test").link("a.test.ts", "tested");
    expect(graph.labelOf("tested")).toBe("test-only");
  });

  it("returns dead-chain for each function of a cycle nothing enters", () => {
    const graph = planted().add("left").add("right").link("left", "right").link("right", "left");
    expect([graph.labelOf("left"), graph.labelOf("right")]).toEqual(["dead-chain", "dead-chain"]);
  });

  it("returns tooling-only when only a script refers to a function", () => {
    const graph = planted().add("helper").module("scripts/x.ts", "tooling");
    expect(graph.link("scripts/x.ts", "helper").labelOf("helper")).toBe("tooling-only");
  });

  it("returns tooling-and-test when a script and a test refer to a function", () => {
    const graph = planted()
      .add("helper")
      .module("scripts/x.ts", "tooling")
      .module("a.test.ts", "test")
      .link("scripts/x.ts", "helper")
      .link("a.test.ts", "helper");
    expect(graph.labelOf("helper")).toBe("tooling-and-test");
  });

  it("returns test-only for what only a test's double calls when the double implements a port", () => {
    const graph = planted()
      .add("Port", { kind: "interface" })
      .member("port.send", "Port", { kind: "port-method" })
      .add("Double", { kind: "class", cat: "test", file: "a.test.ts" })
      .member("double.send", "Double", { cat: "test", file: "a.test.ts" })
      .add("helper")
      .link("port.send", "double.send", "impl", "heritage")
      .link("double.send", "helper")
      .link(ENTRY, "port.send")
      .link(ENTRY, "Double");
    expect(graph.labelOf("helper")).toBe("test-only");
  });

  it("returns operation when a script the repository runs refers to a function", () => {
    const graph = planted().add("seed").module("scripts/seed.ts", "tooling");
    graph.link("scripts/seed.ts", "seed");
    expect(graph.labelOf("seed", ["scripts/seed.ts"])).toBe("operation");
  });

  it("returns test-only when the file the repository runs is a test", () => {
    const graph = planted().add("seed").module("a.test.ts", "test").link("a.test.ts", "seed");
    expect(graph.labelOf("seed", ["a.test.ts"])).toBe("test-only");
  });

  it("returns operation when a script the repository runs names an interface", () => {
    const graph = planted().add("Shape", { kind: "interface" }).module("scripts/s.ts", "tooling");
    graph.link("scripts/s.ts", "Shape", "type");
    expect(graph.labelOf("Shape", ["scripts/s.ts"])).toBe("operation");
  });

  it.each(["function", "class", "const", "method", "key", "enum", "enum-member", "namespace"])(
    "returns type-only when reached code names the type of a %s alone",
    (kind) => {
      const graph = planted().add("thing", { kind }).link(ENTRY, "thing", "type");
      expect(graph.labelOf("thing")).toBe("type-only");
    }
  );

  it("returns named-by-live-code for what a constant calls when only its type is named", () => {
    const graph = planted().add("TABLE", { kind: "const" }).add("make").link("TABLE", "make");
    expect(graph.link(ENTRY, "TABLE", "type").labelOf("make")).toBe("named-by-live-code");
  });

  it("returns live for two types that name each other when reached code names one", () => {
    const graph = planted().add("Left", { kind: "type" }).add("Right", { kind: "type" });
    graph.link(ENTRY, "Left", "type").link("Left", "Right", "type").link("Right", "Left", "type");
    expect([graph.labelOf("Left"), graph.labelOf("Right")]).toEqual(["live", "live"]);
  });

  it("returns live when reached code names an interface or an ambient constant", () => {
    const graph = planted()
      .add("Shape", { kind: "interface" })
      .add("AMBIENT", { kind: "const", flags: ["ambient"] })
      .link(ENTRY, "Shape", "type")
      .link(ENTRY, "AMBIENT", "type");
    expect([graph.labelOf("Shape"), graph.labelOf("AMBIENT")]).toEqual(["live", "live"]);
  });

  it("returns live for what a type names when reached code names the type", () => {
    const graph = planted()
      .add("Outer", { kind: "interface" })
      .add("Inner", { kind: "interface" })
      .link(ENTRY, "Outer", "type")
      .link("Outer", "Inner", "type");
    expect(graph.labelOf("Inner")).toBe("live");
  });

  it("returns no-ref for a method when its class runs and nothing calls the method", () => {
    const graph = planted().add("Store", { kind: "class" }).member("save", "Store");
    expect(graph.link(ENTRY, "Store").labelOf("save")).toBe("no-ref");
  });

  it("returns live for the class when reached code calls its method", () => {
    const graph = planted().add("Store", { kind: "class" }).member("save", "Store");
    expect(graph.link(ENTRY, "save").labelOf("Store")).toBe("live");
  });

  it("returns live for what a module loads when a declaration of the module runs", () => {
    const graph = planted().add("run").module("packages/shared/src/other.ts");
    graph.link(LIBRARY, "packages/shared/src/other.ts", "import");
    graph.add("sideEffect", { file: "packages/shared/src/other.ts" });
    graph.link("packages/shared/src/other.ts", "sideEffect").link(ENTRY, "run");
    expect(graph.labelOf("sideEffect")).toBe("live");
  });

  it.each(["whole", "dyn"])(
    "returns live for a container and every key when it is read %s",
    (kind) => {
      const graph = planted()
        .add("TABLE", { kind: "const" })
        .member("first", "TABLE", { kind: "key" })
        .link(ENTRY, "TABLE", kind);
      expect([graph.labelOf("TABLE"), graph.labelOf("first")]).toEqual(["live", "live"]);
    }
  );

  it("returns live for a container with no member when it is read whole", () => {
    const graph = planted().add("EMPTY", { kind: "const" }).link(ENTRY, "EMPTY", "whole");
    expect(graph.labelOf("EMPTY")).toBe("live");
  });

  it("returns no-ref for a member of an anonymous type when its container is read whole", () => {
    const graph = planted()
      .add("TABLE", { kind: "const" })
      .member("inner", "TABLE", { kind: "port-method", flags: ["anon"] })
      .link(ENTRY, "TABLE", "whole");
    expect(graph.labelOf("inner")).toBe("no-ref");
  });

  it("returns live for an implementation when its member is called and its class runs", () => {
    const graph = planted()
      .add("Port", { kind: "interface" })
      .member("port.send", "Port", { kind: "port-method" })
      .add("Adapter", { kind: "class" })
      .member("adapter.send", "Adapter")
      .link("port.send", "adapter.send", "impl", "heritage")
      .link(ENTRY, "port.send")
      .link(ENTRY, "Adapter");
    expect([graph.labelOf("adapter.send"), graph.labelOf("Port")]).toEqual(["live", "live"]);
  });

  it("returns no-ref for an implementation when nothing runs its class", () => {
    const graph = planted()
      .add("Port", { kind: "interface" })
      .member("port.send", "Port", { kind: "port-method" })
      .add("Adapter", { kind: "class" })
      .member("adapter.send", "Adapter")
      .link("port.send", "adapter.send", "impl", "heritage")
      .link(ENTRY, "port.send");
    expect(graph.labelOf("adapter.send")).toBe("no-ref");
  });

  it("returns live for the member of an extending interface nothing else names", () => {
    const graph = planted()
      .add("Base", { kind: "interface" })
      .member("base.send", "Base", { kind: "port-method" })
      .add("Wide", { kind: "interface" })
      .member("wide.send", "Wide", { kind: "port-method" })
      .link("base.send", "wide.send", "impl", "heritage")
      .link(ENTRY, "base.send");
    expect(graph.labelOf("wide.send")).toBe("live");
  });

  it("returns no-ref for a port member when nothing runs its implementation", () => {
    const graph = planted()
      .add("Port", { kind: "interface" })
      .member("port.send", "Port", { kind: "port-method" })
      .add("Adapter", { kind: "class" })
      .member("adapter.send", "Adapter")
      .link("port.send", "adapter.send", "impl", "heritage");
    expect(graph.labelOf("port.send")).toBe("no-ref");
  });

  it("returns port-bypassed when only the implementation of a port member is called", () => {
    const graph = planted()
      .add("Port", { kind: "interface" })
      .member("port.send", "Port", { kind: "port-method" })
      .add("Adapter", { kind: "class" })
      .member("adapter.send", "Adapter")
      .link("port.send", "adapter.send", "impl", "heritage")
      .link(ENTRY, "adapter.send");
    expect(graph.labelOf("port.send")).toBe("port-bypassed");
  });

  it("returns live for a key when reached code reads the declared member it fills", () => {
    const graph = planted()
      .add("CONFIG", { kind: "const" })
      .member("timeout", "CONFIG", { kind: "key" })
      .link(ENTRY, "timeout", "fills")
      .link(ENTRY, "CONFIG");
    expect(graph.labelOf("timeout")).toBe("live");
  });

  it.each([
    ["toJSON", []],
    ["_write", ["extern-impl"]],
  ])("returns live for %s when its class runs and no code of ours calls it", (name, flags) => {
    const graph = planted().add("Value", { kind: "class" }).member(name, "Value", { flags });
    expect(graph.link(ENTRY, "Value").labelOf(name)).toBe("live");
  });

  it("returns live for the toString of a constant object that runs", () => {
    const graph = planted().add("NAME", { kind: "const" }).member("toString", "NAME");
    expect(graph.link(ENTRY, "NAME").labelOf("toString")).toBe("live");
  });

  it.each([
    "apps/client/app/posts/page.tsx",
    "apps/admin/app/api/route.ts",
    "apps/client/proxy.ts",
    "apps/admin/next.config.ts",
  ])("returns live for what %s exports, its members included", (file) => {
    const graph = planted().module(file, "next");
    graph.add("config", { kind: "const", file, cat: "next" });
    graph.member("matcher", "config", { kind: "key", file, cat: "next" });
    expect([graph.labelOf("config"), graph.labelOf("matcher")]).toEqual(["live", "live"]);
  });

  it("returns live for the component a page exports", () => {
    const file = "apps/client/app/page.tsx";
    const graph = planted().module(file, "next").add("Page", { file, cat: "next" });
    expect(graph.labelOf("Page")).toBe("live");
  });

  it("returns live for what a page exports from another module", () => {
    const file = "apps/client/app/page.tsx";
    const graph = planted().module(file, "next").add("Page").link(file, "Page", "reexport");
    expect(graph.labelOf("Page")).toBe("live");
  });

  it("returns no-ref for what a page keeps to itself and for another file's export", () => {
    const file = "apps/client/app/page.tsx";
    const graph = planted().module(file, "next").add("other");
    graph.add("local", { file, cat: "next", exported: false });
    expect([graph.labelOf("local"), graph.labelOf("other")]).toEqual(["no-ref", "no-ref"]);
  });

  it("returns no-ref for an export when the framework does not load its file", () => {
    const file = "apps/client/components/Card.tsx";
    const graph = planted().module(file, "next").add("Card", { file, cat: "next" });
    expect(graph.labelOf("Card")).toBe("no-ref");
  });

  it("returns live for what an augmentation or a declaration file names", () => {
    const graph = planted()
      .add("global", { kind: "namespace", flags: ["augmentation"] })
      .module("apps/api/src/types.d.ts", "decl")
      .add("Session", { kind: "interface" })
      .add("Request", { kind: "interface" })
      .link("global", "Session", "type")
      .link("apps/api/src/types.d.ts", "Request", "type");
    expect([graph.labelOf("Session"), graph.labelOf("Request")]).toEqual(["live", "live"]);
  });

  it("returns no-ref for a function when only its own member and its container refer to it", () => {
    const graph = planted().add("Store", { kind: "class" }).member("save", "Store");
    graph.link("Store", "save").link("save", "Store");
    expect([graph.labelOf("Store"), graph.labelOf("save")]).toEqual(["no-ref", "no-ref"]);
  });

  it("returns no module and nothing a test or a script declares as unreached", () => {
    const graph = planted().module("packages/shared/src/unloaded.ts");
    graph.add("double", { cat: "test" }).add("tool", { cat: "tooling" });
    expect([...sweepGraph(graph, []).dead.keys()]).toEqual([]);
  });

  it("returns the same labels when an operation file is not in the graph", () => {
    expect(planted().add("alone").labelOf("alone", ["scripts/gone.mjs"])).toBe("no-ref");
  });

  it("throws when an edge leads to a node the graph does not hold", () => {
    const graph = planted();
    graph.edges.push({ src: 0, dst: 99, kind: "value", ctx: "", count: 1, site: "" });
    expect(() => sweepGraph(graph, [])).toThrow("the graph has no node 99");
  });

  it("returns an error when an entry point is not in the graph", () => {
    const { errors } = sweepGraph(new PlantedGraph([ENTRY]), []);
    expect(errors).toEqual([
      "the entry point apps/api/src/cli/createFirstAdministrator.ts is not in the graph",
      "the entry point apps/api/src/cli/turnOffIpAllowlist.ts is not in the graph",
      "the entry point apps/workers/src/bootstrap.ts is not in the graph",
    ]);
  });
});
