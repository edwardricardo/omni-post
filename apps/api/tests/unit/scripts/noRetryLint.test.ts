/**
 * @file noRetryLint.test.ts
 * @description Pins the lint rule that no test, suite or Vitest configuration names `retry`, which
 *   passes a test that fails now and then: every form of the option it refuses, on each family of
 *   test file, and what it leaves alone. Each case lints one fixture source through the ESLint Node
 *   API with the repository's own configuration, under a path no file of the repository holds.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const eslint = new ESLint({ cwd: REPO_ROOT });
const TEST_FILE = "apps/api/tests/unit/zzFixture.test.ts";

/**
 * @description Lints one source as if it were the file and keeps what this rule reports.
 * @param file - The path, from the repository root, the source is linted under
 * @param source - The text of the file
 * @returns The line of each report, in order
 * @throws {Error} When ESLint cannot parse the source, so an empty answer always means no report
 */
async function reportedLines(file: string, source: string): Promise<number[]> {
  const [result] = await eslint.lintText(source, { filePath: path.join(REPO_ROOT, file) });
  if (result === undefined || result.fatalErrorCount > 0) {
    throw new Error(`ESLint did not read ${file}: ${JSON.stringify(result?.messages)}`);
  }
  return result.messages
    .filter(({ message }) => message.startsWith("A retried test passes when it fails once"))
    .map((message) => message.line);
}

describe("the lint rule on retried tests", () => {
  it.each([
    ["a test's options", 'it("a", { retry: 2 }, () => {});'],
    ["a test's options, last", 'test("a", () => {}, { retry: 2 });'],
    ["a suite's options", 'describe("a", { retry: 2 }, () => {});'],
    ["a modified test", 'it.concurrent("a", { retry: 2 }, () => {});'],
    ["a table of tests", 'it.each([1])("a", { retry: 2 }, () => {});'],
    ["a modified table of suites", 'describe.concurrent.each([1])("a", { retry: 2 }, () => {});'],
    ["a table written as a template", 'it.each`a\\n${1}`("a", { retry: 2 }, () => {});'],
    ["a quoted key", 'it("a", { "retry": 2 }, () => {});'],
    ["a retry with a delay", 'it("a", { timeout: 9, retry: { count: 2, delay: 1 } }, () => {});'],
    ["a suite named by a value", "suite(Subject, { retry: 2 }, () => {});"],
  ])("reports %s", async (_form, source) => {
    expect(await reportedLines(TEST_FILE, `${source}\n`)).toEqual([1]);
  });

  it.each([
    "apps/admin/tests/unit/zzFixture.test.tsx",
    "apps/client/tests/unit/zzFixture.test.tsx",
    "apps/client/tests/e2e/zzFixture.spec.ts",
    "apps/admin/e2e/first-administrator/zzFixture.spec.ts",
    "apps/api/tests/integration/zzFixture.integration.test.ts",
    "apps/api/tests/unit/scripts/zzFixture.test.ts",
    "apps/workers/tests/zzFixture.test.ts",
    "packages/ui/tests/zzFixture.test.tsx",
    "packages/core/posts/tests/unit/zzFixture.test.ts",
    "packages/one-added-tomorrow/tests/zzFixture.test.ts",
    "infra/prisma/tests/zzFixture.test.ts",
  ])("reads %s", async (file) => {
    expect(await reportedLines(file, 'it("a", { retry: 2 }, () => {});\n')).toEqual([1]);
  });

  it.each([
    "apps/api/vitest.config.ts",
    "apps/api/vitest.scripts.config.ts",
    "apps/client/vitest.stories.config.ts",
    "packages/core/posts/vitest.config.ts",
    "packages/vitest-shared/src/index.ts",
  ])("reports a retry in the test block of %s", async (file) => {
    const source = "export default { test: { retry: 2, projects: [{ test: { retry: 1 } }] } };\n";

    expect(await reportedLines(file, source)).toEqual([1, 1]);
  });

  it.each([
    ["a retry the code under test takes", 'request("a", { retry: 2 });'],
    ["a client's own options", "createClient({ defaultOptions: { queries: { retry: 0 } } });"],
    ["a call inside a test", 'it("a", () => { request("a", { retry: 2 }); });'],
    ["a row of a table", 'it.each([{ retry: 2 }])("a", () => {});'],
    ["a test's other options", 'it("a", { timeout: 2 }, () => {});'],
  ])("leaves alone %s", async (_form, source) => {
    expect(await reportedLines(TEST_FILE, `${source}\n`)).toEqual([]);
  });
});
