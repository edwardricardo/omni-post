/**
 * @file removedTailwindUtilities.test.ts
 * @description Pins the lint block that refuses the utilities Tailwind 4 removed: which files it
 *   reads, each removed name in the forms a class is written in, and the text it leaves alone. A
 *   class the installed Tailwind does not know compiles to nothing and no other check sees it. Each
 *   case lints one fixture source through the ESLint Node API with the repository's own
 *   configuration, under a path no file of the repository holds.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const eslint = new ESLint({ cwd: REPO_ROOT });

/**
 * @description Lints one source as if it were the file and keeps what this block reports.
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
    .filter((message) => message.message.startsWith("Tailwind 4 removed"))
    .map((message) => message.line);
}

describe("the lint block of the utilities Tailwind 4 removed", () => {
  it.each([
    "apps/admin/components/zzFixture.tsx",
    "apps/client/app/[locale]/zzFixture.tsx",
    "apps/client/providers/zzFixture.tsx",
    "apps/client/lib/zzFixture.ts",
    "packages/ui/src/components/zzFixture.tsx",
  ])("reads %s", async (file: string) => {
    expect(await reportedLines(file, 'export const x = "bg-black bg-opacity-50";\n')).toEqual([1]);
  });

  it("leaves the files of the API alone", async () => {
    const lines = await reportedLines(
      "apps/api/src/zzFixture.ts",
      'export const x = "bg-opacity-50";\n'
    );

    expect(lines).toEqual([]);
  });

  it.each([
    "bg-opacity-50",
    "text-opacity-50",
    "border-opacity-30",
    "divide-opacity-30",
    "ring-opacity-30",
    "placeholder-opacity-30",
    "flex-shrink-0",
    "flex-shrink",
    "flex-grow-0",
    "flex-grow",
    "overflow-ellipsis",
    "decoration-slice",
    "decoration-clone",
    "hover:bg-opacity-[0.3]",
    "!flex-shrink-0",
    "flex-grow!",
  ])("refuses %s among other classes", async (utility: string) => {
    const lines = await reportedLines(
      "apps/client/components/zzFixture.tsx",
      `export const X = () => <i className="p-2 ${utility} m-2" />;\n`
    );

    expect(lines).toEqual([1]);
  });

  it("refuses a removed utility inside a template, the one that takes a value included", async () => {
    const source = [
      "export const a = (on: boolean) => `p-2 flex-shrink-0 ${on}`;",
      "export const b = (n: number) => `bg-black bg-opacity-${n}`;",
      "",
    ].join("\n");

    expect(await reportedLines("apps/client/components/zzFixture.ts", source)).toEqual([1, 2]);
  });

  it("refuses a removed utility written as the key of a conditional class", async () => {
    const source = 'export const x = (on: boolean) => cn("p-2", { "bg-opacity-50": on });\n';

    expect(await reportedLines("apps/client/components/zzFixture.ts", source)).toEqual([1]);
  });

  it("leaves alone the current spellings and a CSS property used as a key", async () => {
    const source = [
      'export const classes = "bg-black/50 opacity-50 shrink-0 grow text-ellipsis box-decoration-clone";',
      'export const style = { "flex-grow": 1, "flex-shrink": 0 };',
      "",
    ].join("\n");

    expect(await reportedLines("apps/client/components/zzFixture.ts", source)).toEqual([]);
  });
});
