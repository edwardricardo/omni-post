/**
 * @file unusedCodeRoutes.test.ts
 * @description Pins `scripts/testing/unused-code/routes.mjs`, the reading of the API's routes and of
 *   who calls them, on a small planted repository: every route of the tree has one row below with
 *   the class it must get and the rule that gives it, so a rule that stops working changes a class.
 *   The graph's nodes and the labels of what production does not reach are written by hand, the
 *   program is built once, and the suite never reads this repository's own code.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT, plantTree, type PlantedTree } from "./unusedCodeTree.test-helpers.js";

interface Program {
  readonly repoFiles: readonly { readonly fileName: string }[];
  readonly relative: (fileName: string) => string;
  readonly categoryOf: (file: string) => string;
}
interface Node {
  readonly id: number;
  readonly kind: string;
  readonly cat: string;
  readonly file: string;
  readonly line: number;
  readonly lines: number;
}
interface Route {
  readonly method: string;
  readonly path: string;
  readonly file: string;
  readonly line: number;
  readonly handler: string;
  readonly class: string;
  readonly evidence: string;
}
interface Input {
  readonly program: Program;
  readonly nodes: readonly Node[];
  readonly deadLabels: ReadonlyMap<number, string>;
  readonly routeTable: readonly string[];
}
interface Classified {
  readonly routes: readonly Route[];
  readonly tableMismatch: readonly Readonly<Record<"what" | "method" | "path" | "site", string>>[];
  readonly unmatchedCalls: readonly {
    readonly file: string;
    readonly line: number;
    readonly method: string;
    readonly callee: string;
    readonly pattern: string;
  }[];
  readonly errors: readonly string[];
}
type Expected = readonly [method: string, path: string, expected: string, reason: string];

const GATE = path.join(REPO_ROOT, "scripts/testing/unused-code");
const { buildProgram } = (await import(path.join(GATE, "program.mjs"))) as {
  buildProgram: (tree: string) => Program;
};
const { classifyRoutes } = (await import(path.join(GATE, "routes.mjs"))) as {
  classifyRoutes: (input: Input) => Classified;
};

const UNREADABLE = "apps/api/src/routes/unreadableRoutes.ts";
const PROXY_CLIENTS = [
  "apps/client/lib/api/clients/request.ts",
  "apps/admin/lib/api/clients/http.ts",
];

/** Every shape a portal's call takes, and the routes no such call reaches. */
const CALLS: readonly Expected[] = [
  ["GET", "/zz-proof/live", "LIVE", "a direct fetch through the proxy"],
  ["POST", "/zz-proof/live", "METHOD-UNCALLED", "the path is called with GET only"],
  ["GET", "/zz-proof/dead-caller", "DEAD-CALLER", "only a function nothing calls names it"],
  ["GET", "/zz-proof/unnamed", "UNNAMED", "only a loose constant names it"],
  [
    "GET",
    "/zz-proof/helper/{id}/x",
    "LIVE",
    "through a helper that joins its base and its endpoint",
  ],
  ["GET", "/zz-proof/nav", "UNNAMED", "only a page navigation names it"],
  ["GET", "/zz-proof/query", "LIVE", "a parameter in the query string is no glued helper template"],
  ["POST", "/zz-proof/alt-a/disable", "LIVE", "a union of string literals folds to an alternation"],
  ["GET", "/zz-proof/{id}/disable", "UNNAMED", "a POST call never reaches a GET route"],
  ["GET", "/zz-proof/static/fixed", "LIVE", "a static segment"],
  [
    "GET",
    "/zz-proof/static/{p}",
    "UNNAMED",
    "router precedence: the static route wins the literal",
  ],
  ["PUT", "/zz-proof/route-form/{id}", "LIVE", "route({ method: [...] }) registers each method"],
  ["DELETE", "/zz-proof/route-form/{id}", "METHOD-UNCALLED", "the path is called with PUT only"],
  ["GET", "/zz-proof/test-only", "TEST-ONLY", "only a test names it"],
  ["GET", "/zz-proof/sse", "LIVE", "new EventSource is an HTTP GET"],
  [
    "DELETE",
    "/zz-proof/via-wrapper",
    "LIVE",
    "the method comes from the outer call of two helper levels",
  ],
  ["GET", "/zz-proof/via-wrapper", "METHOD-UNCALLED", "the path is called with DELETE only"],
  ["GET", "/zz-proof/cond", "LIVE", "both branches of a conditional name one path"],
  ["GET", "/zz-glue/{provider}", "UNNAMED", "a helper's glued template is no call"],
  ["GET", "/zz-glue/customer/me", "LIVE", "through the helper with the glued template"],
  [
    "GET",
    "/zz-proof/external",
    "UNNAMED",
    "only an outside system calls it, which the gate declares in its own list",
  ],
  ["GET", "/zz-pre/inner", "LIVE", "the prefix of register(plugin, { prefix })"],
  ["GET", "/zz-onesegment", "UNNAMED", "a forwarder with no literal segment names no route"],
  [
    "GET",
    "/zz-proof/client-list",
    "LIVE",
    "a string argument (this.baseUrl) never carries the method",
  ],
  ["POST", "/zz-proof/client-list", "METHOD-UNCALLED", "the client lists with GET"],
  [
    "GET",
    "/zz-proof/empty/{id}/x",
    "LIVE",
    'an id folded to "" leaves a hole, not an empty segment',
  ],
  [
    "POST",
    "/zz-proof/opaque",
    "LIVE-WEAK",
    "options in a variable hide the method, which is never assumed GET",
  ],
  ["POST", "/zz-proof/other/disable", "UNNAMED", 'the union "alt-a" | "alt-b" never names "other"'],
  ["PATCH", "/zz-proof/mid-method", "LIVE", "the middle call of a helper chain fixes the method"],
  ["GET", "/zz-proof/mid-method", "METHOD-UNCALLED", "the path is called with PATCH only"],
  [
    "GET",
    "/zz-dglue/{provider}",
    "UNNAMED",
    "a destructured parameter glued to its base is a helper template",
  ],
  [
    "GET",
    "/zz-dglue/customer/me",
    "LIVE",
    "through the helper with the destructured glued template",
  ],
  [
    "GET",
    "/zz-oglue/{provider}",
    "UNNAMED",
    "an options parameter read whole and glued to its base is a helper template",
  ],
  [
    "GET",
    "/zz-oglue/customer/me",
    "LIVE",
    "through the helper that reads opts.endpoint without destructuring it",
  ],
  [
    "DELETE",
    "/zz-odirect/x",
    "LIVE",
    "an options property handed straight to fetch, with the method of the call",
  ],
  [
    "GET",
    "/zz-dglue/customer/nested",
    "LIVE",
    "an options property handed on inside an object to a destructuring helper",
  ],
  [
    "GET",
    "/zz-obase/y",
    "LIVE",
    "two properties of one options parameter, each folded from the caller",
  ],
  [
    "GET",
    "/zz-obase/{other}",
    "UNNAMED",
    "the other property folds to its value, never to a hole that would read as any segment",
  ],
  ["POST", "/zz-alt/one", "LIVE", "a conditional between two paths names both"],
  ["POST", "/zz-alt/two", "LIVE", "a conditional between two paths names both"],
  ["PUT", "/zz-alt/item/{id}", "LIVE", "a conditional method names each of its methods"],
  ["POST", "/zz-alt/item", "LIVE", "a conditional method names each of its methods"],
  ["DELETE", "/zz-alt/item", "METHOD-UNCALLED", "the path is called with PUT or POST only"],
  [
    "GET",
    "/zz-proof/json-get",
    "LIVE",
    "a helper that hands its parameter straight to fetch is a GET of it",
  ],
  ["POST", "/zz-proof/json-get", "METHOD-UNCALLED", "the path is fetched with GET only"],
  [
    "GET",
    "/zz-v/multi",
    "LIVE",
    "a helper that fetches its URL with GET while another call of its body posts: the URL is a GET",
  ],
  ["POST", "/zz-v/audit", "LIVE", "the helper's own POST, read from that call alone"],
  ["POST", "/zz-v/let", "LIVE", "a let assigned the path, then fetched with POST"],
  ["GET", "/zz-v/download", "LIVE", "a JSX link through the proxy is a request the browser makes"],
  ["GET", "/zz-v/admin-call", "LIVE", "the admin portal through its proxy prefix"],
  [
    "PUT",
    "/zz-v/const",
    "LIVE",
    "a helper keeps the URL it builds in a const and fetches it with PUT",
  ],
  ["DELETE", "/zz-v/short", "LIVE", "a shorthand { method } read through its const"],
  [
    "PATCH",
    "/zz-v/mp",
    "LIVE",
    "an outer helper passes { method } to an inner one that reads opts.method by name",
  ],
  [
    "POST",
    "/zz-v/mw",
    "LIVE",
    "an outer helper passes { method } to an inner one that hands its options whole to fetch",
  ],
  ["POST", "/zz-proof/external-opaque", "LIVE-WEAK", "its one caller hides its method"],
];

/** Every shape a registration takes, each called once so that a path misread loses its caller. */
const REGISTRATIONS: readonly Expected[] = [
  ["GET", "/reg/path-key", "LIVE", "route() names its path with `path` and one method"],
  ["GET", "/reg/long-handler", "LIVE", "a handler takes several lines"],
  ["ALL", "/reg/all", "LIVE", "a route of every method is reached by any method"],
  ["HEAD", "/reg/head", "LIVE", "a GET answers for the HEAD of its path"],
  ["GET", "/reg/pattern/{id}", "LIVE", "a parameter with a pattern is a parameter"],
  ["GET", "/reg/files/{*}", "LIVE", "a wildcard is a parameter"],
  ["GET", "/reg/constant", "LIVE", "the path is read through an imported constant"],
  ["GET", "/", "LIVE", "the root is called by the bare proxy prefix"],
  ["GET", "/reg-nest", "LIVE", "a `/` inside a prefixed plugin is the prefix itself"],
  ["GET", "/reg-nest/deep/leaf", "LIVE", "prefixes add up through nested plugins"],
  ["GET", "/reg-wrapped/x", "LIVE", "a plugin is read through the wrapper that receives it"],
  ["GET", "/reg-inline/x", "LIVE", "a plugin written in the call takes its prefix"],
  ["GET", "/reg-one/shared", "LIVE", "a plugin registered twice gives one route per prefix"],
  ["GET", "/reg-two/shared", "UNNAMED", "nothing calls the second prefix of that plugin"],
];

/** Every way a path is written, an address is built, a method is given and a caller is reached. */
const SHAPES: readonly Expected[] = [
  ["GET", "/fold/plus", "LIVE", "two pieces joined with `+`, one of them imported"],
  ["GET", "/fold/wrapped", "LIVE", "parentheses, `as` and `!` change no value"],
  ["GET", "/fold/satisfied", "LIVE", "`satisfies` changes no value"],
  ["GET", "/fold/element", "LIVE", "a constant's property read by its literal key"],
  ["GET", "/fold/property", "LIVE", "a constant's property read by name"],
  ["GET", "/fold/appended", "LIVE", "a variable keeps the value it starts with"],
  ["GET", "/fold/appended/more", "LIVE", "a variable takes what `+=` appends"],
  ["GET", "/fold/again", "LIVE", "a variable assigned from itself keeps its first value"],
  ["GET", "/fold/again/next", "LIVE", "a variable assigned from itself takes the longer value"],
  ["GET", "/fold/reassigned", "LIVE", "an assignment nothing reads leaves the first value"],
  ["GET", "/fold/part-one", "LIVE", "an unread piece matches any text inside its segment"],
  ["GET", "/fold/other", "UNNAMED", "the text around an unread piece still has to match"],
  ["GET", "/fold/file.json", "LIVE", "a dot in a path is a dot"],
  ["GET", "/fold/fileXjson", "UNNAMED", "a dot in a path never matches another character"],
  ["GET", "/fold/cap/a1/unlisted", "LIVE", "past sixteen alternatives a piece matches any text"],
  ["GET", "/fold/eight/unlisted", "UNNAMED", "a union of eight names its eight values only"],
  ["GET", "/fold/nine/unlisted", "LIVE", "a union of nine is an unread piece"],
  ["GET", "/fold/chain", "UNNAMED", "a value more than six references away is not followed"],
  ["GET", "/fold/xfile.json", "UNNAMED", "a segment matches from its first character"],
  ["GET", "/fold/file.jsonx", "UNNAMED", "a segment matches to its last character"],
  ["GET", "/fold/bound/d1", "UNNAMED", "a conditional keeps its first sixteen values"],
  ["GET", "/fold/assigned/d1", "UNNAMED", "a variable keeps its first sixteen values"],
  ["GET", "/fold/half", "LIVE", "one branch of a conditional is read when the other is not"],
  ["GET", "/url/either/one", "LIVE", "an unread segment may be the fixed one"],
  ["GET", "/url/either/{id}", "LIVE", "an unread segment may be the parameter"],
  ["GET", "/url/longer", "UNNAMED", "a longer path is not its beginning"],
  ["PUT", "/glue-wrapped/{provider}", "UNNAMED", "a helper's address stays one inside `as`"],
  ["PUT", "/glue-wrapped/customer/me", "LIVE", "the call that takes the address through `as`"],
  [
    "GET",
    "/zz-dglue/customer/with-spread",
    "LIVE-WEAK",
    "a spread beside the path may carry a method",
  ],
  ["GET", "/helper/direct-spread", "LIVE-WEAK", "a spread given to fetch may carry a method"],
  ["PUT", "/helper/default-options", "LIVE", "options left out fall to their default's method"],
  ["GET", "/helper/default-shared", "LIVE-WEAK", "options whose default is a variable are unread"],
  ["GET", "/helper/built-options", "LIVE-WEAK", "the helper's own options come from a call"],
  ["GET", "/helper/shared-options", "LIVE-WEAK", "the helper spreads what is not its parameter"],
  ["GET", "/helper/left-out", "LIVE", "options left out with no default name no method"],
  ["GET", "/helper/queued", "LIVE-WEAK", "a helper hands its address to an unread call"],
  ["DELETE", "/helper/traced", "LIVE", "a text equal to the path is not the address"],
  ["POST", "/helper/hidden-middle", "LIVE-WEAK", "the middle call hides what it may carry"],
  ["PUT", "/helper/generated", "LIVE-WEAK", "a helper in generated code is not followed"],
  ["POST", "/sink/map", "LIVE-WEAK", "a call that may be no request tells no method"],
  ["POST", "/jsx/button", "LIVE", "a button asks with the method written beside it"],
  ["GET", "/helper/default-spread", "LIVE-WEAK", "a default that spreads hides what it holds"],
  ["GET", "/helper/second-argument", "LIVE-WEAK", "a verb takes its path first, in a helper too"],
  ["GET", "/sink/second-argument", "LIVE-WEAK", "a verb takes its path as its first argument"],
  ["GET", "/sink/socket", "LIVE-WEAK", "a socket's address says nothing of a method"],
  ["GET", "/sink/qualified", "LIVE-WEAK", "only a bare fetch is known to be the request"],
  ["GET", "/url/base", "LIVE", "an unread origin before the path is dropped"],
  ["GET", "/url/hash", "LIVE", "the fragment is no part of the path"],
  ["GET", "/url/trail/{id}", "UNNAMED", "an empty last segment fills no parameter"],
  ["GET", "/url/count/{id}/more", "UNNAMED", "an unread piece never stands for two segments"],
  ["GET", "/glue-plus/{provider}", "UNNAMED", "a parameter glued with `+` is a helper's address"],
  ["GET", "/glue-plus/customer/me", "LIVE", "through the helper that glues with `+`"],
  ["GET", "/glue-number/{page}", "LIVE", "a number glued to text is a value, so it is a call"],
  ["PUT", "/helper/concatenated", "LIVE", "a helper glues its private prefix and takes options"],
  ["GET", "/helper/default-property/a", "LIVE", "a destructured property falls to its default"],
  ["GET", "/helper/default-parameter/a", "LIVE", "a parameter left out falls to its default"],
  ["GET", "/helper/renamed/a", "LIVE", "a destructured property the helper renames"],
  ["GET", "/zz-dglue/customer/shorthand", "LIVE", "the caller gives the property in shorthand"],
  ["GET", "/zz-dglue/customer/forwarded", "LIVE", "a helper hands the property on in shorthand"],
  ["POST", "/helper/upload", "LIVE", "a form body never carries the method"],
  ["POST", "/helper/callback", "LIVE", "a callback never carries the method"],
  ["GET", "/helper/spread", "LIVE-WEAK", "a spread in the call's options may carry a method"],
  ["GET", "/helper/opaque-middle", "LIVE-WEAK", "the middle call's options cannot be read"],
  ["GET", "/helper/four-deep", "LIVE", "an address is followed through four helpers"],
  ["GET", "/helper/five-deep", "LIVE-WEAK", "a fifth helper is not followed"],
  ["GET", "/helper/stream", "LIVE", "a helper that opens an event stream asks with GET"],
  ["PUT", "/helper/verb", "LIVE", "a helper that hands its address to a client's verb"],
  ["GET", "/helper/returned", "LIVE-WEAK", "a helper that only returns the address hides its use"],
  ["PUT", "/helper/shorthand-method", "LIVE", "`{ method }` read through the helper's parameter"],
  ["POST", "/method/lower", "LIVE", "a method is read whatever its case"],
  ["PUT", "/method/typed", "LIVE", "a shorthand method takes each value of its type"],
  ["POST", "/method/typed", "LIVE", "a shorthand method takes each value of its type"],
  ["PUT", "/method/half-read", "LIVE-WEAK", "a method read on one branch only is unknown"],
  ["POST", "/sink/verb", "LIVE", "a verb called on a client is a request"],
  ["GET", "/sink/map", "LIVE-WEAK", "a `get` on a map is no request"],
  ["GET", "/sink/tracked", "LIVE-WEAK", "a call nothing reads takes the path"],
  ["GET", "/sink/proxied", "LIVE-WEAK", "a call nothing reads takes the proxied path"],
  ["GET", "/sink/navigated", "UNNAMED", "a navigation is no request, even through the proxy"],
  ["GET", "/sink/request", "LIVE", "new Request with no options is a GET"],
  ["POST", "/jsx/form", "LIVE", "a form asks with the method it names"],
  ["GET", "/jsx/form-get", "LIVE", "a form with no method asks with GET"],
  ["POST", "/jsx/form-unread", "LIVE-WEAK", "a form's method in a variable is unknown"],
  ["GET", "/jsx/page", "UNNAMED", "a link outside the proxy is a page navigation"],
  ["GET", "/jsx/image/{id}", "LIVE", "an attribute's expression through the proxy is a request"],
  ["GET", "/from/worker", "LIVE", "the workers are callers"],
  ["GET", "/from/ui", "LIVE", "the UI package is a caller"],
  ["GET", "/from/api", "UNNAMED", "the API calling itself is no caller"],
  ["GET", "/reach/dead-method", "DEAD-CALLER", "the innermost declaration around the call decides"],
  ["GET", "/reach/live-method", "LIVE", "the class production reaches holds a live call too"],
  ["GET", "/reach/both", "LIVE", "one live call is enough beside an unreached one"],
];

const EXPECTED = [...CALLS, ...REGISTRATIONS, ...SHAPES];
const TABLE = [...new Set(EXPECTED.map(([, routePath]) => routePath)), "/vv-table-only"];

/** The declarations of the planted tree no deployable reaches, with the label the sweep gives. */
const UNREACHED = [
  { file: "apps/client/lib/proof/helpers.ts", opens: "function neverCalled(", label: "no-ref" },
  { file: "apps/client/lib/proof/reach.ts", opens: "  neverRun(", label: "test-only" },
  { file: "apps/client/lib/proof/reach.ts", opens: "  alsoNeverRun(", label: "dead-chain" },
] as const;

const makeNode = (overrides: Partial<Node>): Node => ({
  id: 0,
  kind: "module",
  cat: "next",
  file: "",
  line: 1,
  lines: 0,
  ...overrides,
});

const lineOfText = (text: string, opens: string): number =>
  text.slice(0, text.indexOf(opens)).split("\n").length;

describe("classifyRoutes", () => {
  let planted: PlantedTree;
  let program: Program;
  let nodes: Node[];
  let deadLabels: Map<number, string>;
  let classified: Classified;

  const without = (...files: string[]): Program => ({
    ...program,
    repoFiles: program.repoFiles.filter((file) => !files.includes(program.relative(file.fileName))),
  });
  const classify = (overrides: Partial<Input> = {}): Classified =>
    classifyRoutes({
      program: without(UNREADABLE),
      nodes,
      deadLabels,
      routeTable: TABLE,
      ...overrides,
    });
  const routeOf = (method: string, routePath: string, from = classified) =>
    from.routes.find((route) => route.method === method && route.path === routePath);
  const lineIn = (file: string, opens: string): number =>
    lineOfText(readFileSync(path.join(planted.root, file), "utf8"), opens);

  beforeAll(() => {
    planted = plantTree("routes");
    program = buildProgram(planted.root);
    nodes = program.repoFiles.map((file, id) => {
      const relative = program.relative(file.fileName);
      return makeNode({ id, file: relative, cat: program.categoryOf(relative) });
    });
    const reached = makeNode({
      id: nodes.length,
      kind: "class",
      file: "apps/client/lib/proof/reach.ts",
      line: 2,
      lines: 13,
    });
    nodes.push(reached);
    deadLabels = new Map();
    for (const { file, opens, label } of UNREACHED) {
      const id = nodes.length;
      nodes.push(makeNode({ id, kind: "function", file, line: lineIn(file, opens), lines: 3 }));
      deadLabels.set(id, label);
    }
    classified = classify();
  }, 120_000);

  afterAll(() => planted.remove());

  it.each(EXPECTED)("returns for %s %s the class %s when %s", (method, routePath, expected) => {
    expect(routeOf(method, routePath)?.class).toBe(expected);
  });

  it("returns exactly the planted routes when the tree also holds a map and a test's server", () => {
    const planned = EXPECTED.map(([method, routePath]) => `${method} ${routePath}`);

    const found = classified.routes.map((route) => `${route.method} ${route.path}`);

    expect([...found].sort()).toEqual(
      [...planned, "GET /vv-hidden", "GET /vv-not-in-table", "GET /vv-shown"].sort()
    );
  });

  it("returns the routes ordered by path and then by method", () => {
    const order = classified.routes.map((route) => [route.path, route.method] as const);

    const sorted = [...order].sort(
      ([pathA, methodA], [pathB, methodB]) =>
        pathA.localeCompare(pathB) || methodA.localeCompare(methodB)
    );

    expect(order).toEqual(sorted);
  });

  it("returns where a route is registered and the lines of its handler", () => {
    const file = "apps/api/src/routes/registrationShapes.ts";
    const inline = lineIn(file, "child.get(");
    const named = lineIn(file, "app.get(REGISTERED_PATHS.status");

    expect(routeOf("GET", "/reg-inline/x")).toMatchObject({
      file,
      line: inline,
      handler: `${file}:${inline}-${inline}`,
    });
    const long = lineIn(file, 'app.get("/reg/long-handler"');
    expect(routeOf("GET", "/reg/long-handler")?.handler).toBe(`${file}:${long}-${long + 2}`);
    expect(routeOf("GET", "/reg/constant")).toMatchObject({
      line: named,
      handler: `${file}:${named}-${named}`,
    });
  });

  it("returns the live call as the evidence of a live route", () => {
    const file = "apps/client/lib/proof/reach.ts";

    expect(routeOf("GET", "/reach/both")?.evidence).toBe(
      `${file}:${lineIn(file, 'fetch("/api/backend/reach/live-method")')}[GET]`
    );
  });

  it("returns the sweep's label in the evidence when no caller is reached", () => {
    const file = "apps/client/lib/proof/reach.ts";

    expect(routeOf("GET", "/reach/dead-method")?.evidence).toBe(
      `${file}:${lineIn(file, 'fetch("/api/backend/reach/dead-method")')}[GET]{dead:test-only}`
    );
  });

  it("returns the first three calls as the evidence when there are more", () => {
    const file = "apps/client/lib/proof/registeredCalls.ts";
    const first = lineIn(file, 'fetch("/api/backend/reg-one/shared")');

    expect(routeOf("GET", "/reg-one/shared")?.evidence).toBe(
      [first, first + 1, first + 2].map((line) => `${file}:${line}[GET]`).join(" ")
    );
  });

  it("returns DEAD-CALLER when the later of two overlapping declarations is unreached", () => {
    const file = "apps/workers/src/call.ts";
    const id = nodes.length;
    const overlapping = [
      ...nodes,
      makeNode({ id, kind: "function", file, line: 1, lines: 2 }),
      makeNode({ id: id + 1, kind: "function", file, line: 2, lines: 2 }),
    ];
    const labels = new Map([...deadLabels, [id + 1, "no-ref"]]);

    const later = classify({ nodes: overlapping, deadLabels: labels });

    expect(routeOf("GET", "/from/worker", later)?.class).toBe("DEAD-CALLER");
  });

  it("returns the test that names a route as its evidence", () => {
    expect(routeOf("GET", "/zz-proof/test-only")?.evidence).toBe(
      "apps/client/tests/proof/proof.test.ts:3[GET]{test}"
    );
  });

  it("returns TEST-ONLY when the graph holds no node of the calling file", () => {
    const partial = nodes.filter((node) => node.file !== "apps/workers/src/call.ts");

    const route = routeOf("GET", "/from/worker", classify({ nodes: partial }));

    expect(route?.class).toBe("TEST-ONLY");
    expect(route?.evidence).toBe("apps/workers/src/call.ts:2[GET]{none}");
  });

  it("returns the mismatches of both sides and leaves a hidden route out", () => {
    const file = "apps/api/src/routes/proofRoutes.ts";

    expect(classified.tableMismatch).toEqual([
      {
        what: "static-not-in-table",
        method: "GET",
        path: "/vv-not-in-table",
        site: `${file}:${lineIn(file, 'app.get("/vv-not-in-table"')}`,
      },
      {
        what: "static-not-in-table",
        method: "GET",
        path: "/vv-shown",
        site: `${file}:${lineIn(file, 'app.get("/vv-shown"')}`,
      },
      { what: "table-not-found-statically", method: "", path: "/vv-table-only", site: "" },
    ]);
  });

  it("returns a live call no route answers", () => {
    const file = "apps/client/app/proof/calls.tsx";

    expect(classified.unmatchedCalls).toContainEqual({
      file,
      line: lineIn(file, 'fetch("/api/backend/zz-v/nowhere"'),
      method: "POST",
      callee: "fetch",
      pattern: "/zz-v/nowhere",
    });
  });

  it.each([
    ["/url/count/${?}", "a piece of it is unread, which shows as a hole"],
    ["/api/backend-status/report", "a longer first segment is not the proxy prefix"],
    ["/sink/unanswered", "an unread call takes it through the proxy"],
  ])("returns the unanswered call %s when %s", (pattern) => {
    expect(classified.unmatchedCalls.map((call) => call.pattern)).toContain(pattern);
  });

  it.each([
    ["/reach/none", "only unreached code asks for it"],
    ["/zz-proof/none", "only a test asks for it"],
    ["/sink/none", "the call that takes it may be no request"],
    ["//cdn.example.com/url/elsewhere", "another host answers it"],
    ["/zz-proof/live", "a route answers it"],
  ])("returns no unanswered call for %s when %s", (pattern) => {
    expect(classified.unmatchedCalls.filter((call) => call.pattern === pattern)).toEqual([]);
  });

  it("returns no error when every registration can be read", () => {
    expect(classified.errors).toEqual([]);
  });

  it("returns an error for each registration whose method or path cannot be read", () => {
    const withUnreadable = classify({ program });

    expect(withUnreadable.errors).toEqual([
      `${UNREADABLE}:5: the method of the route cannot be read`,
      `${UNREADABLE}:6: the method of the route cannot be read`,
      `${UNREADABLE}:7: the path of the route cannot be read`,
      `${UNREADABLE}:8: the method of the route cannot be read`,
    ]);
  });

  it("returns an error when neither portal names the proxy prefix", () => {
    const { errors } = classify({ program: without(UNREADABLE, ...PROXY_CLIENTS) });

    expect(errors).toEqual([expect.stringContaining("no proxy prefix")]);
  });

  it("returns an error when the API registers no route", () => {
    const api = program.repoFiles
      .map((file) => program.relative(file.fileName))
      .filter((file) => file.startsWith("apps/api/src/"));

    const { errors } = classify({ program: without(...api), routeTable: [] });

    expect(errors).toEqual([expect.stringContaining("no route registration")]);
  });

  it("returns the same answer when the same program is read again", () => {
    expect(classify()).toEqual(classified);
  });
});
