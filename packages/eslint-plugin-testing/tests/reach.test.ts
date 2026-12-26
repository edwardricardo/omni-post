/**
 * @file reach.test.ts
 * @description Pins `reachOf`, the read behind `testing/no-unreached-test` and the UNREACHED verdict
 *              of `pnpm mutation-diff`: whether anything a test block runs can depend on code
 *              outside its file. Each case is the text of a test file and, per block, what the read
 *              says. The unreached cases are the shapes a repository grows such tests in: a literal
 *              read back, a double the file implements, a typed fixture. The reached ones are the
 *              ways a value of the code gets to an assertion, each of which a deletion resting on a
 *              wrong `false` would lose.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { discoverBlocks } from "../src/blocks.js";
import { reachOf } from "../src/reach.js";

const HEADER = 'import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";';

/** The title of each block of a test file and whether the read says it is reached. */
const reachIn = (...lines: string[]): Record<string, boolean> => {
  const file = discoverBlocks([HEADER, ...lines].join("\n"), "pkg/tests/a.test.tsx");
  const reach = reachOf(file);
  return Object.fromEntries(file.blocks.map((block) => [block.title, reach.get(block) ?? true]));
};

describe("reachOf: a block that reaches nothing outside its file", () => {
  it.each([
    [
      "a literal it reads back",
      ['it("t", () => { const post = { kind: "STORY" }; expect(post.kind).toBe("STORY"); });'],
    ],
    [
      "a double the file implements over a port it imports as a type",
      [
        'import type { RolePort } from "@core/domain/RolePort.js";',
        "class Fake implements RolePort { rows = new Map(); find(id: string) { return this.rows.get(id); } }",
        "let port: RolePort;",
        "beforeEach(() => { port = new Fake(); });",
        'it("t", () => { expect(port.find("x")).toBeUndefined(); });',
      ],
    ],
    [
      "a double that wraps its own literal in a Result",
      [
        'import { ok, type Result } from "@shared/types";',
        "const port = { list: (): Result<string[], Error> => ok([]) };",
        'it("t", () => { expect(port.list().ok).toBe(true); });',
      ],
    ],
    [
      "a mock it calls itself",
      [
        'it("t", async () => { const run = vi.fn().mockResolvedValue(1); expect(await run()).toBe(1); });',
      ],
    ],
    [
      "its own literals beside a subject only its neighbours call",
      [
        'import { Adapter } from "../src/Adapter.js";',
        "const adapter = new Adapter();",
        'const URL_BASE = "https://example.com";',
        'it("calls", () => { const post = { url: URL_BASE }; expect(adapter.kindOf(post)).toBe(1); });',
        'it("t", () => { const post = { url: URL_BASE }; expect(post.url).toBe(URL_BASE); });',
      ],
    ],
    [
      "a pure module of Node",
      [
        'import path from "node:path";',
        'it("t", () => { expect(path.join("a", "b")).toBe("a/b"); });',
      ],
    ],
  ])("says so of %s", (_label, lines) => {
    expect(reachIn(...lines)["t"]).toBe(false);
  });

  it("says so of a block whose own variable takes the name of a value of the code", () => {
    const reach = reachIn(
      'import { run } from "../src/run.js";',
      "const result = run();",
      'it("t", () => { const result = 1; expect(result).toBe(1); });'
    );

    expect(reach).toEqual({ t: false });
  });

  it("tells it from its neighbour that calls the code, though both name a local the same", () => {
    const reach = reachIn(
      'import { kindOf } from "../src/kind.js";',
      'it("calls", () => { const kind = kindOf("a"); expect(kind).toBe("A"); });',
      'it("reads back", () => { const kind = "A"; expect(kind).toBe("A"); });'
    );

    expect(reach).toEqual({ calls: true, "reads back": false });
  });
});

describe("reachOf: a block the code can turn red", () => {
  const subject = 'import { run } from "../src/run.js";';

  it.each([
    ["calls the code", [subject, 'it("t", () => { expect(run()).toBe(1); });']],
    [
      "calls the code and asserts on something else, since the call can throw",
      [subject, 'it("t", () => { run(); expect(1).toBe(1); });'],
    ],
    [
      "reads what a hook got from the code",
      [
        subject,
        "let result: number;",
        "beforeEach(() => { result = run(); });",
        'it("t", () => { expect(result).toBe(1); });',
      ],
    ],
    [
      "calls a helper of the file that calls the code",
      [
        subject,
        "function helper() { return run(); }",
        'it("t", () => { expect(helper()).toBe(1); });',
      ],
    ],
    [
      "reads an array that a double handed to the code writes to",
      [
        subject,
        "const seen: string[] = [];",
        "const port = { save: (row: string) => { seen.push(row); } };",
        "beforeEach(() => { run(port); });",
        'it("t", () => { expect(seen).toEqual(["a"]); });',
      ],
    ],
    [
      "reads an array that a class built for the code writes to",
      [
        subject,
        "const seen: string[] = [];",
        "class Port { save(row: string) { seen.push(row); } }",
        "beforeEach(() => { run(new Port()); });",
        'it("t", () => { expect(seen).toEqual(["a"]); });',
      ],
    ],
    [
      "reads what another block of the file wrote from the code",
      [
        subject,
        "const results: number[] = [];",
        'it("first", () => { const one = run(); results[0] = one; expect(one).toBe(1); });',
        'it("t", () => { expect(results).toEqual([1]); });',
      ],
    ],
    [
      "reads the error the code threw",
      [
        subject,
        "let failure: unknown;",
        "beforeEach(() => { try { run(); } catch (error) { failure = error; } });",
        'it("t", () => { expect(failure).toBeUndefined(); });',
      ],
    ],
    [
      "runs over a table the code gives",
      [
        'import { ROWS } from "../src/rows.js";',
        'it.each(ROWS)("t", (row) => { expect(row).toBe(1); });',
      ],
    ],
    [
      "extends a class of the code",
      [
        'import { Base } from "../src/Base.js";',
        "class Sub extends Base {}",
        'it("t", () => { expect(new Sub().size).toBe(1); });',
      ],
    ],
    [
      "renders a component",
      [
        'import { Card } from "../src/Card.js";',
        'it("t", () => { const card = <Card />; expect(card.props).toEqual({}); });',
      ],
    ],
    [
      "asserts with a matcher of the code",
      [
        'import { matchers } from "../src/matchers.js";',
        "expect.extend(matchers);",
        'it("t", () => { expect({ id: 1 }).toBeAPost(); });',
      ],
    ],
    [
      "counts the timers a hook's call left running",
      [
        subject,
        "beforeEach(() => { vi.useFakeTimers(); run(); });",
        'it("t", () => { expect(vi.getTimerCount()).toBe(0); });',
      ],
    ],
    [
      "compares with a file by its path",
      ['it("t", async () => { await expect("a").toMatchFileSnapshot("./a.txt"); });'],
    ],
    [
      "compiles a string through a constructor",
      ['it("t", () => { expect((() => 1).constructor("return 1")()).toBe(1); });'],
    ],
    [
      "runs other test files",
      [
        'import { run } from "node:test";',
        'it("t", async () => { for await (const event of run()) expect(event).toBe(1); });',
      ],
    ],
    [
      "reads what a function of the file stored of the code's value",
      [
        subject,
        "let captured: unknown;",
        "function remember(value: unknown) { captured = value; }",
        "beforeEach(() => { remember(run()); });",
        'it("t", () => { expect(captured).toBe(1); });',
      ],
    ],
    [
      "reads what a function of the file put into a collection",
      [
        subject,
        "const rows = new Map<string, unknown>();",
        "const put = (key: string, ...values: unknown[]) => { rows.set(key, values); };",
        'beforeEach(() => { put("a", run()); });',
        'it("t", () => { expect(rows.get("a")).toEqual([1]); });',
      ],
    ],
    [
      "reads a flag a catch sets when the code throws",
      [
        subject,
        "let threw = false;",
        "beforeEach(() => { try { run(); } catch { threw = true; } });",
        'it("t", () => { expect(threw).toBe(false); });',
      ],
    ],
    [
      "reads a flag a condition on the code sets",
      [
        subject,
        "let passed = false;",
        "beforeEach(async () => { if (await run()) passed = true; });",
        'it("t", () => { expect(passed).toBe(true); });',
      ],
    ],
    [
      "reads a count of what the code gave",
      [
        subject,
        "let count = 0;",
        "beforeEach(() => { for (const _row of run()) count++; });",
        'it("t", () => { expect(count).toBe(2); });',
      ],
    ],
    [
      "names a parameter as the file's value it reads",
      [
        subject,
        "const result = run();",
        'it("t", () => { expect(result).toBe(2); [1].forEach((result) => String(result)); });',
      ],
    ],
    [
      "loads the code through vi.importActual",
      [
        'it("t", async () => { const code = await vi.importActual("../src/run.js"); expect(code).toEqual({}); });',
      ],
    ],
    [
      "loads the code through a member taken from vi",
      [
        "const { importMock } = vi;",
        'it("t", async () => { expect(await importMock("../src/run.js")).toEqual({}); });',
      ],
    ],
    [
      "reads what a callback handed to a tag of the code wrote",
      [
        'import { html } from "../src/html.js";',
        "const calls: unknown[] = [];",
        "const record = (value: unknown) => calls.push(value);",
        "beforeEach(() => { html`${record}`; });",
        'it("t", () => { expect(calls).toEqual([1]); });',
      ],
    ],
    [
      "calls a function of the code given its type arguments",
      [
        'import { make } from "../src/make.js";',
        "const makeText = make<string>;",
        'it("t", () => { expect(makeText("a")).toBe("a"); });',
      ],
    ],
    [
      "compares a snapshot written by a serializer of the code",
      [
        'import { serializer } from "../src/serializer.js";',
        "expect.addSnapshotSerializer(serializer);",
        'it("t", () => { expect({ a: 1 }).toMatchInlineSnapshot("a"); });',
      ],
    ],
    [
      "is registered by a loop over what the code gives",
      [subject, 'for (const row of run()) { it("t", () => { expect(row).toBe(1); }); }'],
    ],
    [
      "is registered by a loop over what a function of the file gets from the code",
      [
        subject,
        "function rows() { return run(); }",
        'for (const row of rows()) { it("t", () => { expect(row).toBe(1); }); }',
      ],
    ],
    [
      "is registered by a function whose parameter defaults to the code",
      [
        'import { Real } from "../src/Real.js";',
        'function contract(real = new Real()) { it("t", () => { expect(real.size).toBe(1); }); }',
        "contract();",
      ],
    ],
    [
      "sits in a describe that runs over a table of the code",
      [
        subject,
        'describe.each(run())("d", (row) => { it("t", () => { expect(row).toBe(1); }); });',
      ],
    ],
    [
      "reads what a hook built by the code wrote",
      [
        subject,
        "const store: number[] = [];",
        "beforeEach(run(store));",
        'it("t", () => { expect(store).toEqual([1]); });',
      ],
    ],
    [
      "reads a global whose name a parameter elsewhere takes",
      [
        "const read = (process: { a: number }) => process.a;",
        'it("t", () => { expect(process.env["NODE_ENV"]).toBe("test"); });',
      ],
    ],
    [
      "sits in a file that takes vitest's chai, which plugins extend",
      ['import { chai } from "vitest";', 'it("t", () => { expect("a-b").to.be.slug; });'],
    ],
    [
      "reads a name nobody declares",
      ['it("t", () => { expect(matchMedia("(min-width: 1px)").matches).toBe(true); });'],
    ],
    [
      "reads a name declared as somebody else's",
      [
        "declare const testServer: { url: string };",
        'it("t", () => { expect(testServer.url).toBe("x"); });',
      ],
    ],
    [
      "sits in a file that imports a module for its effects alone",
      ['import "../src/register.js";', 'it("t", () => { expect({}.toString()).toBe("x"); });'],
    ],
    [
      "loads the code dynamically",
      [
        'it("t", async () => { const { run } = await import("../src/run.js"); expect(run()).toBe(1); });',
      ],
    ],
    [
      "reads the document a setup rendered into",
      ['it("t", () => { expect(document.title).toBe("Posts"); });'],
    ],
    [
      "reads a file of the repository",
      [
        'import { readFileSync } from "node:fs";',
        'const text = readFileSync("schema.prisma", "utf8");',
        'it("t", () => { expect(text).toContain("model"); });',
      ],
    ],
    [
      "calls a value the file names as a runner's global",
      [subject, "const suite = run();", 'it("t", () => { expect(suite).toBe(1); });'],
    ],
    [
      "passes a page another runner gives it",
      [
        'import { test } from "@playwright/test";',
        'test("t", async ({ page }) => { expect(await page.title()).toBe("Posts"); });',
      ],
    ],
    [
      "asserts on types, which the type checker holds",
      [
        'import type { Post } from "../src/Post.js";',
        'it("t", () => { expectTypeOf<Post>().toHaveProperty("id"); });',
      ],
    ],
    ["runs a callback passed by name", ["const body = () => {};", 'it("t", body);']],
  ])("says so of a block that %s", (_label, lines) => {
    expect(reachIn(...lines)["t"]).toBe(true);
  });
});
