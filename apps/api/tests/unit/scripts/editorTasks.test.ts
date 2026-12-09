/**
 * @file editorTasks.test.ts
 * @description Holds the tasks of the editor (`.vscode/tasks.json`) to the workspace's own tools: no
 *              task names, in its command or its arguments on any platform, a launcher that fetches
 *              the program it runs, and the type-check task runs the root type check from the root.
 *              What a script that a task starts does in its turn is not read here.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

/** A value the editor takes as text, or as an object that holds the text. */
type Quoted = string | { readonly value: string | readonly string[] };

/** What a task runs and where. A platform block of a task overrides these same keys. */
interface TaskRun {
  readonly command?: Quoted;
  readonly args?: readonly Quoted[];
  readonly options?: { readonly cwd?: string };
}

/** What this suite reads of one task of the editor. */
interface EditorTask extends TaskRun {
  readonly label: string;
  readonly windows?: TaskRun;
  readonly linux?: TaskRun;
  readonly osx?: TaskRun;
}

/** The words that fetch the program they run: a copy no lockfile records. */
const FETCHING_WORDS: ReadonlySet<string> = new Set(["npx", "bunx", "pnpx", "dlx"]);
/** The pairs that do the same: a package manager and its subcommand, whatever flags stand between. */
const FETCHING_PAIRS: readonly (readonly [string, string])[] = [
  ["npm", "exec"],
  ["npm", "x"],
  ["bun", "x"],
];

/** A file of the repository as strict JSON: a comment or a trailing comma is refused by name. */
const jsonOf = (file: string): unknown => {
  const text = readFileSync(path.join(REPO_ROOT, file), "utf8");
  try {
    return JSON.parse(text) as unknown;
  } catch (cause) {
    throw new Error(`${file} is read as strict JSON, with no comment and no trailing comma`, {
      cause,
    });
  }
};

/** The keys that, at the level of the file, give every task a default for what it runs or where. */
const FILE_LEVEL_DEFAULTS = ["command", "args", "options", "windows", "linux", "osx"] as const;

const editorFile = (): Record<string, unknown> =>
  jsonOf(".vscode/tasks.json") as Record<string, unknown>;

const editorTasks = (): EditorTask[] => (editorFile() as { tasks: EditorTask[] }).tasks;

const rootScripts = (): Record<string, string> =>
  (jsonOf("package.json") as { scripts: Record<string, string> }).scripts;

const textOf = (value: Quoted | undefined): string => {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  return typeof value.value === "string" ? value.value : value.value.join(" ");
};

/**
 * Every word a run hands its shell, quotes and operators left out, each by its last path segment
 * and without the extension a Windows launcher carries (`npx.cmd`).
 */
const wordsOf = ({ command, args = [] }: TaskRun): string[] =>
  [textOf(command), ...args.map(textOf)]
    .join(" ")
    .split(/[\s;&|()'"`]+/)
    .map((word) => (word.split(/[/\\]/).at(-1) ?? "").replace(/\.(?:cmd|exe|ps1)$/i, ""))
    .filter((word) => word !== "");

/**
 * Whether a run names a launcher that fetches the program it runs. A pair counts when its
 * subcommand stands anywhere after its manager: a flag between them may take a value of its own.
 */
const fetchesItsProgram = (run: TaskRun): boolean => {
  const words = wordsOf(run);
  return (
    words.some((word) => FETCHING_WORDS.has(word)) ||
    FETCHING_PAIRS.some(([manager, subcommand]) =>
      words.some((word, at) => word === manager && words.slice(at + 1).includes(subcommand))
    )
  );
};

/** The runs of a task: its own and the one of each platform block it holds. */
const runsOf = (task: EditorTask): TaskRun[] =>
  [task, task.windows, task.linux, task.osx].filter((run) => run !== undefined);

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("the tasks of the editor", () => {
  it("name no launcher that fetches the program it runs, in a command or an argument on any platform", () => {
    const tasks = editorTasks();
    const offenders = tasks.filter((task) => runsOf(task).some(fetchesItsProgram));

    expect(tasks.length).toBeGreaterThan(0);
    expect(offenders.map(({ label }) => label)).toEqual([]);
  });

  it("take no default from the level of the file for what they run or where", () => {
    const file = editorFile();

    expect(FILE_LEVEL_DEFAULTS.filter((key) => key in file)).toEqual([]);
  });

  it("run the root type check, as the root script declares it, from the root and on every platform", () => {
    const typeChecks = editorTasks().filter(({ label }) => label.includes("Type Check"));

    expect(
      typeChecks.map((task) => ({
        command: task.command,
        args: task.args,
        cwd: task.options?.cwd,
        platformBlocks: runsOf(task).length - 1,
      }))
    ).toEqual([{ command: "pnpm", args: ["typecheck"], cwd: undefined, platformBlocks: 0 }]);
    expect(rootScripts().typecheck).toBe("turbo run typecheck");
  });
});
