/**
 * @file ghRunnerOptions.test.ts
 * @description Holds the two runners of GitHub's CLI to one set of spawn options. `ghIn` of
 *   `scripts/testing/lib/open-pulls.mjs` starts `gh` itself, because the issue reminder's
 *   `createGh` takes no working directory, so an option one of them passes and the other does not
 *   fails here. `node:child_process` is replaced for this file: no process starts and no call
 *   reaches GitHub.
 * @layer infrastructure
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

/** What a runner hands `execFileSync`: the program, its arguments and the spawn options. */
type Spawn = (file: string, args: readonly string[], options: Record<string, unknown>) => string;

const execFileSync = vi.hoisted(() => vi.fn<Spawn>());

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  execFileSync,
}));

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

/** Runs `gh` with the arguments and returns its standard output. */
type Gh = (args: readonly string[]) => string;

const { ghIn } = (await import(path.join(REPO_ROOT, "scripts/testing/lib/open-pulls.mjs"))) as {
  readonly ghIn: (directory: string) => Gh;
};
const { createGh } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/issue-reminder.mjs")
)) as { readonly createGh: () => Gh };

/** The options the issue reminder's runner starts `gh` with. */
const REMINDER_OPTIONS = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const ARGUMENTS = ["issue", "list"];
const DIRECTORY = "/a/checkout";

describe("the two runners of gh", () => {
  beforeEach(() => {
    execFileSync.mockReset();
    execFileSync.mockReturnValue("");
  });

  it("starts gh from ghIn with the options createGh passes, plus the directory as its working directory", () => {
    createGh()(ARGUMENTS);
    ghIn(DIRECTORY)(ARGUMENTS);

    expect(execFileSync.mock.calls).toStrictEqual([
      ["gh", ARGUMENTS, REMINDER_OPTIONS],
      ["gh", ARGUMENTS, { ...REMINDER_OPTIONS, cwd: DIRECTORY }],
    ]);
  });
});
