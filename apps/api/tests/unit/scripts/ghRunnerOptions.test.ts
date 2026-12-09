/**
 * @file ghRunnerOptions.test.ts
 * @description Holds the one runner of GitHub's CLI, `createGh` of
 *   `scripts/testing/lib/issue-reminder.mjs`, to its spawn options: the arguments an array,
 *   `encoding: "utf8"` and `stdio: ["ignore", "pipe", "pipe"]`, and, when the caller names a
 *   directory, that directory as `gh`'s own working directory and no other change. A caller that
 *   names none starts `gh` as it always did. `node:child_process` is replaced for this file: the
 *   replacement records each call and, in the one case that starts a process, hands it to Node's own
 *   `execFileSync` with a directory that does not exist, so `gh` never starts and no call reaches
 *   GitHub.
 * @layer infrastructure
 */
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const { createGh } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/issue-reminder.mjs")
)) as { readonly createGh: (directory?: string) => Gh };

/** The options the issue reminder's runner starts `gh` with. */
const REMINDER_OPTIONS = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] };
const ARGUMENTS = ["issue", "list"];
const DIRECTORY = "/a/checkout";

/** What a call threw, or `undefined` when it returned. */
const thrownBy = (call: () => unknown): unknown => {
  try {
    call();
  } catch (error) {
    return error;
  }
  return undefined;
};

let scratch = "";

describe("the runner of gh", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    execFileSync.mockReset();
    execFileSync.mockReturnValue("");
    scratch = realpathSync(mkdtempSync(path.join(tmpdir(), "gh-runner-")));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(scratch, { recursive: true, force: true });
  });

  it("starts gh with the reminder's options and no working directory of its own when createGh names none", () => {
    createGh()(ARGUMENTS);

    expect(execFileSync.mock.calls).toStrictEqual([["gh", ARGUMENTS, REMINDER_OPTIONS]]);
  });

  it("starts gh with the same options plus the directory as its working directory when createGh names one", () => {
    createGh(DIRECTORY)(ARGUMENTS);

    expect(execFileSync.mock.calls).toStrictEqual([
      ["gh", ARGUMENTS, { ...REMINDER_OPTIONS, cwd: DIRECTORY }],
    ]);
  });

  it("leaves the process's working directory untouched when a call in a directory fails", async () => {
    const { execFileSync: spawn } =
      await vi.importActual<typeof import("node:child_process")>("node:child_process");
    execFileSync.mockImplementation((file, args, options) =>
      String(spawn(file, [...args], options))
    );
    const before = process.cwd();
    const chdir = vi.spyOn(process, "chdir");
    const missing = path.join(scratch, "no-such-directory");

    const thrown = thrownBy(() => createGh(missing)(["api", "repos/{owner}/{repo}/pulls"]));

    expect(chdir.mock.calls).toStrictEqual([]);
    expect(process.cwd()).toBe(before);
    expect(thrown).toMatchObject({ code: "ENOENT", syscall: "spawnSync gh", path: "gh" });
  });
});
