/**
 * @file editorTasks.test.ts
 * @description Holds the tasks of the editor (`.vscode/tasks.json`) to the workspace's own tools: no
 *              task starts its program through a launcher that fetches it outside the lockfile, and
 *              the type-check task runs the root type check, which checks every package.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

/** What this suite reads of one task of the editor. */
interface EditorTask {
  readonly label: string;
  readonly command?: string;
  readonly args?: readonly string[];
}

/** The commands that fetch the program they run: it is a copy no lockfile records. */
const FETCHING_COMMANDS = ["npx", "bunx"] as const;
/** The package managers whose `dlx` subcommand does the same. */
const PACKAGE_MANAGERS = ["pnpm", "yarn"] as const;

const textOf = (file: string): string => readFileSync(path.join(REPO_ROOT, file), "utf8");

const editorTasks = (): EditorTask[] =>
  (JSON.parse(textOf(".vscode/tasks.json")) as { tasks: EditorTask[] }).tasks;

const rootScripts = (): Record<string, string> =>
  (JSON.parse(textOf("package.json")) as { scripts: Record<string, string> }).scripts;

/** Whether a task starts its program through a launcher that fetches it. */
const fetchesItsProgram = ({ command = "", args = [] }: EditorTask): boolean =>
  FETCHING_COMMANDS.some((name) => name === command) ||
  (PACKAGE_MANAGERS.some((name) => name === command) && args[0] === "dlx");

describe("the tasks of the editor", () => {
  it("start no program through a launcher that fetches it outside the lockfile", () => {
    const tasks = editorTasks();

    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.filter(fetchesItsProgram).map(({ label }) => label)).toEqual([]);
  });

  it("run the root type check, a script the root manifest declares, in the task that checks types", () => {
    const typeChecks = editorTasks().filter(({ label }) => label.includes("Type Check"));

    expect(typeChecks.map(({ command, args }) => ({ command, args }))).toEqual([
      { command: "pnpm", args: ["typecheck"] },
    ]);
    expect(Object.keys(rootScripts())).toContain("typecheck");
  });
});
