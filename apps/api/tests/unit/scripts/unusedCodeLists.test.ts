/**
 * @file unusedCodeLists.test.ts
 * @description Pins `scripts/testing/unused-code/lists.mjs`: the shape of the two lists, the proofs
 *   a declaration needs, and the comparison of a run's findings with both.
 * @layer infrastructure
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./unusedCodeTree.test-helpers.js";

interface Entry {
  readonly group: string;
  readonly file: string;
  readonly key: string;
}
interface Declaration extends Entry {
  readonly reason: string;
  readonly evidence?: { readonly file: string; readonly text: string };
  readonly plan?: string;
  readonly decision?: string;
}
interface Finding extends Entry {
  readonly state: string;
  readonly line: number;
}
interface Sources {
  readonly tracked: ReadonlySet<string>;
  readonly read: (file: string) => string | null;
  readonly planStates: (id: string) => string[];
}
interface ListsModule {
  readonly parseBaseline: (document: unknown) => { entries: Entry[]; errors: string[] };
  readonly parseDeclared: (document: unknown) => { entries: Declaration[]; errors: string[] };
  readonly judge: (
    findings: readonly Finding[],
    lists: { baseline: readonly Entry[]; declared: readonly Declaration[] },
    sources: Sources,
    renames: ReadonlyMap<string, string>
  ) => {
    added: Finding[];
    moved: { from: Entry; to: Finding }[];
    settled: Entry[];
    declarations: string[];
  };
  readonly updatedBaseline: (
    baseline: readonly Entry[],
    verdict: { moved: { from: Entry; to: Finding }[]; settled: Entry[] }
  ) => Record<string, Record<string, string[]>>;
  readonly grownSince: (
    base: readonly Entry[],
    head: readonly Entry[],
    renames: ReadonlyMap<string, string>
  ) => Entry[];
}

const {
  parseBaseline,
  parseDeclared,
  judge: judgeSince,
  updatedBaseline,
  grownSince,
} = (await import(path.join(REPO_ROOT, "scripts/testing/unused-code/lists.mjs"))) as ListsModule;

/** The comparison of a change that renamed nothing, unless the case says so. */
const judge = (
  findings: Parameters<ListsModule["judge"]>[0],
  lists: Parameters<ListsModule["judge"]>[1],
  sources: Sources,
  renames: ReadonlyMap<string, string> = new Map()
): ReturnType<ListsModule["judge"]> => judgeSince(findings, lists, sources, renames);

const BASELINE = "scripts/testing/unused-code/baseline.json";
const DECLARED = "scripts/testing/unused-code/declared.json";
const ENVIRONMENT_EXAMPLE = "ops/.env.example";

const makeEntry = (over: Partial<Entry> = {}): Entry => ({
  group: "code",
  file: "packages/shared/src/text.ts",
  key: "forgotten",
  ...over,
});
const makeFinding = (over: Partial<Finding> = {}): Finding => ({
  ...makeEntry(),
  state: "no-ref",
  line: 5,
  ...over,
});
const makeDeclaration = (over: Partial<Declaration> = {}): Declaration => ({
  ...makeEntry(),
  reason: "An outside system calls it.",
  ...("plan" in over || "decision" in over
    ? {}
    : { evidence: { file: "ops/scrape.yml", text: "metrics_path" } }),
  ...over,
});
const makeSources = (over: Partial<Sources> = {}): Sources => ({
  tracked: new Set([
    "ops/scrape.yml",
    "a/tests/b.test.ts",
    "a/fixtures/scrape.yml",
    "a/src/b.spec.ts",
    ENVIRONMENT_EXAMPLE,
    BASELINE,
  ]),
  read: () => "metrics_path: /metrics",
  planStates: (id) => (id === "OPEN" ? ["open"] : id === "NEXT" ? ["in progress"] : []),
  ...over,
});

describe("parseBaseline", () => {
  it("returns one entry per name when the document is whole", () => {
    expect(parseBaseline({ code: { "a.ts": ["one", "two"] } })).toEqual({
      entries: [
        { group: "code", file: "a.ts", key: "one" },
        { group: "code", file: "a.ts", key: "two" },
      ],
      errors: [],
    });
  });

  it.each([
    ["the document is a list", [], `${BASELINE} is not an object`],
    [
      "a group is unknown",
      { other: { a: ["one"] } },
      `${BASELINE}: other is no group with its files`,
    ],
    ["a file holds no name", { code: { a: [] } }, `${BASELINE}: code a holds no list of names`],
    ["a name is no text", { code: { a: ["x", 1] } }, `${BASELINE}: code a holds no list of names`],
    ["a name repeats", { code: { a: ["x", "x"] } }, `${BASELINE}: code a x is listed twice`],
  ])("returns an error when %s", (_what, document, error) => {
    const { entries, errors } = parseBaseline(document);
    expect(errors).toEqual([error]);
    expect(entries.every(({ key }) => key === "x")).toBe(true);
  });
});

describe("parseDeclared", () => {
  it("returns the entries when each has a reason and one proof", () => {
    const shortest = { reason: "it is called outside", evidence: { file: "a.yml", text: "/get" } };
    const entries = [
      makeDeclaration(),
      makeDeclaration({ key: "later", plan: "OPEN" }),
      makeDeclaration({ key: "shortest", ...shortest }),
    ];
    expect(parseDeclared(entries)).toEqual({ entries, errors: [] });
  });

  const { evidence: _evidence, ...withoutProof } = makeDeclaration();
  it.each([
    ["it is no object", "text", "is not an object"],
    ["its group is unknown", { ...makeDeclaration(), group: "other" }, "names no group"],
    ["its key is blank", makeDeclaration({ key: " " }), "names no file and key"],
    [
      "its reason is short",
      makeDeclaration({ reason: "in use" }),
      "gives no reason of 4 words or more",
    ],
    [
      "it carries both proofs",
      { ...makeDeclaration(), plan: "OPEN" },
      "needs one proof: evidence, plan or decision",
    ],
    ["it carries no proof", withoutProof, "needs one proof: evidence, plan or decision"],
    ["its plan id is blank", makeDeclaration({ plan: "" }), "names no record of the plan"],
    ["its decision is blank", makeDeclaration({ decision: " " }), "names no record of the plan"],
    [
      "it has an unknown field",
      { ...makeDeclaration(), note: "x" },
      "carries the unknown field note",
    ],
    [
      "its evidence is too short",
      makeDeclaration({ evidence: { file: "a.yml", text: "get" } }),
      "has evidence too short",
    ],
    [
      "its evidence is null",
      { ...makeDeclaration(), evidence: null },
      "has evidence with no file and text",
    ],
    [
      "its evidence has no text",
      { ...makeDeclaration(), evidence: { file: "a.yml" } },
      "has evidence with no file and text",
    ],
  ])("returns an error when %s", (_what, entry, problem) => {
    expect(parseDeclared([entry])).toEqual({
      entries: [],
      errors: [`${DECLARED}: entry 1 ${problem}`],
    });
  });

  it("returns an error when the document is no list", () => {
    expect(parseDeclared({}).errors).toEqual([`${DECLARED} is not a list`]);
  });

  it("returns an error when an entry repeats", () => {
    expect(parseDeclared([makeDeclaration(), makeDeclaration()]).errors).toEqual([
      `${DECLARED}: code packages/shared/src/text.ts forgotten is listed twice`,
    ]);
  });
});

describe("judge", () => {
  it("returns nothing when the baseline holds the finding, whatever its line and state", () => {
    const verdict = judge(
      [makeFinding({ line: 99, state: "test-only" })],
      { baseline: [makeEntry()], declared: [] },
      makeSources()
    );
    expect(verdict).toEqual({ added: [], moved: [], settled: [], declarations: [] });
  });

  it.each([{ key: "newer" }, { file: "packages/shared/src/moved.ts" }, { group: "env" }])(
    "returns the finding as added when neither list holds %o",
    (over) => {
      const finding = makeFinding(over);
      const { added } = judge(
        [makeFinding(), finding],
        { baseline: [makeEntry()], declared: [] },
        makeSources()
      );
      expect(added).toEqual([finding]);
    }
  );

  it("returns the baseline entry as settled when no finding matches it", () => {
    const lists = { baseline: [makeEntry()], declared: [] };
    expect(judge([], lists, makeSources()).settled).toEqual([makeEntry()]);
  });

  it("returns the baseline entry as settled when a declaration covers it", () => {
    const lists = { baseline: [makeEntry()], declared: [makeDeclaration()] };
    expect(judge([makeFinding()], lists, makeSources())).toEqual({
      added: [],
      moved: [],
      settled: [makeEntry()],
      declarations: [],
    });
  });

  it("returns the entry as moved when git records that its file was renamed", () => {
    const to = makeFinding({ file: "packages/shared/src/moved.ts" });
    const lists = { baseline: [makeEntry()], declared: [] };
    const renames = new Map([[makeEntry().file, to.file]]);
    expect(judge([to], lists, makeSources(), renames)).toEqual({
      added: [],
      moved: [{ from: makeEntry(), to }],
      settled: [],
      declarations: [],
    });
  });

  it.each([
    ["no file was renamed", new Map()],
    ["another file was renamed there", new Map([["b.ts", "packages/shared/src/moved.ts"]])],
    ["its file was renamed elsewhere", new Map([[makeEntry().file, "c.ts"]])],
  ])("returns a new thing of the name that left as added when %s", (_what, renames) => {
    const other = makeFinding({ file: "packages/shared/src/moved.ts" });
    const lists = { baseline: [makeEntry()], declared: [] };
    expect(judge([other], lists, makeSources(), renames)).toEqual({
      added: [other],
      moved: [],
      settled: [makeEntry()],
      declarations: [],
    });
  });

  it("returns nothing when a decision of the plan says the thing stays", () => {
    const lists = { baseline: [], declared: [makeDeclaration({ decision: "STAYS" })] };
    const sources = makeSources({ planStates: () => ["closed-by-decision"] });
    expect(judge([makeFinding()], lists, sources).declarations).toEqual([]);
  });

  it.each(["OPEN", "NEXT"])("returns nothing when the plan holds %s open", (plan) => {
    const lists = { baseline: [], declared: [makeDeclaration({ plan })] };
    expect(judge([makeFinding()], lists, makeSources()).declarations).toEqual([]);
  });

  it.each([
    [
      "the plan record is closed",
      makeDeclaration({ plan: "DONE" }),
      { planStates: () => ["closed-by-pull-request"] },
      "the plan's DONE is closed-by-pull-request",
    ],
    [
      "the decision it names is a record a pull request closed",
      makeDeclaration({ decision: "DONE" }),
      { planStates: () => ["closed-by-pull-request"] },
      "the plan's DONE is closed-by-pull-request",
    ],
    [
      "the decision it names is still open",
      makeDeclaration({ decision: "OPEN" }),
      {},
      "the plan's OPEN is open",
    ],
    [
      "the plan has no such record",
      makeDeclaration({ plan: "NONE" }),
      {},
      "the plan holds 0 records NONE",
    ],
    [
      "two records carry the id",
      makeDeclaration({ plan: "TWIN" }),
      { planStates: () => ["open", "open"] },
      "the plan holds 2 records TWIN",
    ],
    [
      "the text left the file",
      makeDeclaration(),
      { read: () => "" },
      "ops/scrape.yml does not hold its text",
    ],
    [
      "the file cannot be read",
      makeDeclaration(),
      { read: () => null },
      "ops/scrape.yml does not hold its text",
    ],
    [
      "the file is outside the repository",
      makeDeclaration({ evidence: { file: "../outside.yml", text: "metrics_path" } }),
      {},
      "../outside.yml is not tracked",
    ],
    [
      "the file is a test",
      makeDeclaration({ evidence: { file: "a/tests/b.test.ts", text: "metrics_path" } }),
      {},
      "a/tests/b.test.ts is a test, which is no use",
    ],
    [
      "the file is in a folder of tests",
      makeDeclaration({ evidence: { file: "a/fixtures/scrape.yml", text: "metrics_path" } }),
      {},
      "a/fixtures/scrape.yml is a test, which is no use",
    ],
    [
      "the file has a test's suffix",
      makeDeclaration({ evidence: { file: "a/src/b.spec.ts", text: "metrics_path" } }),
      {},
      "a/src/b.spec.ts is a test, which is no use",
    ],
    [
      "the file is the gate's own list",
      makeDeclaration({ evidence: { file: BASELINE, text: "metrics_path" } }),
      {},
      `${BASELINE} is the gate's own list`,
    ],
  ])("returns the declaration when %s", (_what, entry, over, problem) => {
    const lists = { baseline: [], declared: [entry] };
    expect(judge([makeFinding()], lists, makeSources(over)).declarations).toEqual([
      `code packages/shared/src/text.ts forgotten: ${problem}`,
    ]);
  });

  it("returns the declaration and opens nothing when it names an environment file", () => {
    const opened: string[] = [];
    const read = (file: string): string => {
      opened.push(file);
      return "metrics_path";
    };
    const evidence = { file: ENVIRONMENT_EXAMPLE, text: "metrics_path" };
    const lists = { baseline: [], declared: [makeDeclaration({ evidence })] };
    const { declarations } = judge([makeFinding()], lists, makeSources({ read }));
    expect(declarations).toEqual([
      `code packages/shared/src/text.ts forgotten: ${ENVIRONMENT_EXAMPLE} is not tracked`,
    ]);
    expect(opened).toEqual([]);
  });

  it("returns the declaration when the detectors no longer report it", () => {
    const lists = { baseline: [], declared: [makeDeclaration()] };
    expect(judge([], lists, makeSources()).declarations).toEqual([
      "code packages/shared/src/text.ts forgotten: the detectors no longer report it, so the entry leaves",
    ]);
  });
});

describe("updatedBaseline", () => {
  it("returns the baseline without what settled and with what moved in its new place", () => {
    const kept = makeEntry({ file: "b.ts", key: "kept" });
    const from = makeEntry({ file: "c.ts", key: "walker" });
    const to = makeFinding({ file: "a.ts", key: "walker" });
    const verdict = { moved: [{ from, to }], settled: [makeEntry()] };
    expect(updatedBaseline([makeEntry(), kept, from], verdict)).toEqual({
      code: { "a.ts": ["walker"], "b.ts": ["kept"] },
    });
  });
});

describe("grownSince", () => {
  const base = [makeEntry(), makeEntry({ file: "b.ts" })];

  it("returns nothing when the list shrank or an entry followed its renamed file", () => {
    expect(grownSince(base, [makeEntry()], new Map())).toEqual([]);
    const followed = [makeEntry(), makeEntry({ file: "moved.ts" })];
    expect(grownSince(base, followed, new Map([["b.ts", "moved.ts"]]))).toEqual([]);
  });

  it.each([
    ["a new name", makeEntry({ key: "newer" })],
    ["the same name in another group", makeEntry({ group: "env" })],
    ["a known name in a file nothing was renamed to", makeEntry({ file: "a-third.ts" })],
  ])("returns the entry when the list took %s", (_what, entry) => {
    expect(grownSince(base, [entry, ...base], new Map([["b.ts", "moved.ts"]]))).toEqual([entry]);
  });
});
