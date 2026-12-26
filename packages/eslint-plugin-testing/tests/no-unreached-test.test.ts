/**
 * @file no-unreached-test.test.ts
 * @description RuleTester suite for `testing/no-unreached-test`, which reports a test block that
 *              asserts something and reaches no code outside its own file. The read itself is
 *              pinned by `reach.test.ts`; here, what the rule makes of it: the report's place and
 *              title in vitest and node:test, the block with no assertion it leaves to
 *              `testing/no-empty-test`, and the one report a file the classifier cannot read gets.
 * @layer infrastructure
 */
import { RuleTester } from "eslint";
import tsParser from "@typescript-eslint/parser";
import { describe, it, vi } from "vitest";
import rule from "../src/rules/no-unreached-test.js";
import { classifyFile } from "../src/classify.js";
import { classifierError, unreadableFile } from "./fixtures/unreadable.js";

vi.mock("../src/classify.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/classify.js")>();
  return { ...actual, classifyFile: vi.fn(actual.classifyFile) };
});

RuleTester.describe = describe;
RuleTester.it = it;

const ruleTester = new RuleTester({
  languageOptions: { parser: tsParser, ecmaVersion: 2022, sourceType: "module" },
});

const VITEST_FILE = "stories.test.ts";
const NODE_FILE = "stories.integration.test.ts";
const vitest = (...body: string[]) => ({
  code: ['import { describe, expect, it } from "vitest";', ...body].join("\n"),
  filename: VITEST_FILE,
});
const nodeTest = (...body: string[]) => ({
  code: [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    ...body,
  ].join("\n"),
  filename: NODE_FILE,
});

ruleTester.run("no-unreached-test", rule, {
  valid: [
    vitest(
      'import { kindOf } from "../src/kind.js";',
      'it("reads a story", () => {',
      '  expect(kindOf({ kind: "STORY" })).toBe("STORY");',
      "});"
    ),
    nodeTest(
      'import { setupTest } from "./setup.js";',
      'test("reads a story", async () => {',
      "  const context = await setupTest();",
      "  assert.equal(await context.count(), 0);",
      "});"
    ),
    vitest('it("publishes a story", () => {', '  const post = { kind: "STORY" };', "});"),
  ],
  invalid: [
    {
      ...vitest(
        'import { Adapter } from "../src/Adapter.js";',
        'describe("stories", () => {',
        "  const adapter = new Adapter();",
        '  it("detects a story", () => {',
        '    const post = { kind: "STORY" };',
        '    expect(post.kind).toBe("STORY");',
        "  });",
        '  it("detects a reel", () => {',
        '    expect(adapter.kindOf({})).toBe("REEL");',
        "  });",
        "});"
      ),
      errors: [
        {
          messageId: "unreachedTest",
          data: { title: "detects a story" },
          line: 5,
          column: 3,
          endLine: 8,
          endColumn: 5,
        },
      ],
    },
    {
      ...nodeTest(
        'test("refuses a past time", () => {',
        "  const past = new Date(Date.now() - 60_000);",
        "  assert.ok(past < new Date());",
        "});"
      ),
      errors: [{ messageId: "unreachedTest", data: { title: "refuses a past time" }, line: 3 }],
    },
    {
      ...vitest('it("detects a story", () => { expect("STORY").toBe("STORY"); });'),
      before: () => {
        vi.mocked(classifyFile).mockReturnValue(unreadableFile(VITEST_FILE));
      },
      after: () => {
        vi.mocked(classifyFile).mockReset();
      },
      errors: [classifierError(VITEST_FILE)],
    },
  ],
});
