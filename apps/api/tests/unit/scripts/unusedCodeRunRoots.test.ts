/**
 * @file unusedCodeRunRoots.test.ts
 * @description Pins `scripts/testing/unused-code/run-roots.mjs`: which code files a repository runs
 *   outside its deployables. Each case tracks its own few files in a temporary repository.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { REPO_ROOT } from "./unusedCodeTree.test-helpers.js";

interface RunRootsModule {
  readonly readRunRoots: (root: string) => { files: string[]; errors: string[] };
}

const { readRunRoots } = (await import(
  path.join(REPO_ROOT, "scripts/testing/unused-code/run-roots.mjs")
)) as RunRootsModule;

let root = "";

/** Tracks the files, plus an empty module for each path of `code`. */
const track = (files: Readonly<Record<string, string>>, code: readonly string[] = []): void => {
  const all = { ...files, ...Object.fromEntries(code.map((file) => [file, ""])) };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  execFileSync("git", ["add", "--all", "--force"], { cwd: root });
};

const manifest = (name: string, scripts: Record<string, string>, more = {}): string =>
  JSON.stringify({ name, scripts, ...more });
const workflow = (command: string): string =>
  `jobs:\n  one:\n    steps:\n      - run: ${command}\n`;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "run-roots-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("readRunRoots", () => {
  it("returns the file when a workflow starts it with a runtime", () => {
    track({ ".github/workflows/a.yml": workflow("node tools/job.mjs --flag") }, ["tools/job.mjs"]);
    expect(readRunRoots(root)).toEqual({ files: ["tools/job.mjs"], errors: [] });
  });

  it("returns the file when a workflow runs the script that starts it", () => {
    const files = {
      "package.json": manifest("root", { seed: "pnpm --filter @x/db fill" }),
      "db/package.json": manifest("@x/db", { fill: "tsx src/fill.ts" }),
      ".github/workflows/a.yml": workflow("pnpm seed"),
    };
    track(files, ["db/src/fill.ts"]);
    expect(readRunRoots(root).files).toEqual(["db/src/fill.ts"]);
  });

  it("returns nothing when only a document names the script", () => {
    const files = { "package.json": manifest("root", { job: "tsx job.ts" }), "a.md": "pnpm job" };
    track(files, ["job.ts"]);
    expect(readRunRoots(root).files).toEqual([]);
  });

  it("returns only the filtered package's file when two packages hold the script", () => {
    const files = {
      "a/package.json": manifest("@x/a", { job: "tsx job.ts" }),
      "b/package.json": manifest("@x/b", { job: "tsx job.ts" }),
      "run.sh": "pnpm --filter=@x/b job\n",
    };
    track(files, ["a/job.ts", "b/job.ts"]);
    expect(readRunRoots(root).files).toEqual(["b/job.ts"]);
  });

  it("returns the manifest's own file when a script names a namesake elsewhere", () => {
    const files = {
      "a/package.json": manifest("@x/a", { all: "pnpm job", job: "tsx job.ts" }),
      "b/package.json": manifest("@x/b", { job: "tsx job.ts" }),
      "run.sh": "pnpm -C a all\n",
    };
    track(files, ["a/job.ts", "b/job.ts"]);
    expect(readRunRoots(root).files).toEqual(["a/job.ts"]);
  });

  it("returns both files when a runner names a script two packages hold", () => {
    const files = {
      "a/package.json": manifest("@x/a", { job: "tsx job.ts" }),
      "b/package.json": manifest("@x/b", { job: "tsx job.ts" }),
      "run.sh": "pnpm job\n",
    };
    track(files, ["a/job.ts", "b/job.ts"]);
    expect(readRunRoots(root).files).toEqual(["a/job.ts", "b/job.ts"]);
  });

  it("returns another package's file when a script names one its manifest lacks", () => {
    const files = {
      "a/package.json": manifest("@x/a", { all: "pnpm job" }),
      "b/package.json": manifest("@x/b", { job: "tsx job.ts" }),
      "run.sh": "pnpm all\n",
    };
    track(files, ["b/job.ts"]);
    expect(readRunRoots(root).files).toEqual(["b/job.ts"]);
  });

  it.each([
    ["--filter @x/a --filter @x/b", ["a/job.ts", "b/job.ts"]],
    ["--filter '@x/*'", ["a/job.ts", "b/job.ts", "c/job.ts"]],
    ["--filter @x/a...", ["a/job.ts", "b/job.ts", "c/job.ts"]],
    ["--dir c", ["c/job.ts"]],
  ])("returns the files of the packages %s names", (filter, expected) => {
    const files = {
      "a/package.json": manifest("@x/a", { job: "tsx job.ts" }),
      "b/package.json": manifest("@x/b", { job: "tsx job.ts" }),
      "c/package.json": manifest("@x/c", { job: "tsx job.ts" }),
      "run.sh": `pnpm ${filter} job\n`,
    };
    track(files, ["a/job.ts", "b/job.ts", "c/job.ts"]);
    expect(readRunRoots(root).files).toEqual(expected);
  });

  it("returns the hook's file when its script is run", () => {
    const scripts = { job: "echo", prejob: "tsx before.ts", postjob: "tsx after.ts" };
    track({ "package.json": manifest("root", scripts), "run.sh": "pnpm job" }, [
      "before.ts",
      "after.ts",
    ]);
    expect(readRunRoots(root).files).toEqual(["after.ts", "before.ts"]);
  });

  it.each(["prepare", "preinstall", "postinstall", "prepack", "postpack", "prepublishOnly"])(
    "returns the file of the lifecycle script %s when nothing names it",
    (script) => {
      track({ "package.json": manifest("root", { [script]: "node life.mjs" }) }, ["life.mjs"]);
      expect(readRunRoots(root).files).toEqual(["life.mjs"]);
    }
  );

  it("returns nothing when turbo's file holds a command in a text of its own", () => {
    track({ "turbo.json": '{ "note": "node job.mjs" }' }, ["job.mjs"]);
    expect(readRunRoots(root).files).toEqual([]);
  });

  it("returns nothing when a runner only prints the name of a script", () => {
    track({ "package.json": manifest("root", { job: "tsx job.ts" }), "run.sh": 'echo "job"' }, [
      "job.ts",
    ]);
    expect(readRunRoots(root).files).toEqual([]);
  });

  it.each(["node name job.ts", "tsx --import tsx/esm name job.ts"])(
    "returns nothing when the first word %s starts is no file",
    (command) => {
      track({ "run.sh": command }, ["job.ts"]);
      expect(readRunRoots(root).files).toEqual([]);
    }
  );

  it("returns the one file whose path ends as the command says, and none when two do", () => {
    track({ "run.sh": "node /app/tools/one.mjs\nnode ./tools/two.mjs\nnode three.mjs" }, [
      "x/app/tools/one.mjs",
      "x/tools/two.mjs",
      "y/tools/two.mjs",
      "x/three.mjs",
    ]);
    expect(readRunRoots(root).files).toEqual(["x/app/tools/one.mjs"]);
  });

  it("returns nothing when a command runs Prisma and no configuration is tracked", () => {
    track({ "run.sh": "prisma generate" });
    expect(readRunRoots(root)).toEqual({ files: [], errors: [] });
  });

  it("returns the file of a lifecycle script, of a turbo task and of a staged command", () => {
    const files = {
      "package.json": manifest(
        "root",
        { prepare: "node life.mjs", task: "node task.mjs" },
        { "lint-staged": { "*": ["node staged.mjs"] } }
      ),
      "turbo.json": '{ "tasks": { "task": {} } }',
    };
    track(files, ["life.mjs", "task.mjs", "staged.mjs"]);
    expect(readRunRoots(root).files).toEqual(["life.mjs", "staged.mjs", "task.mjs"]);
  });

  it("returns the started file and not a path the command names as an argument", () => {
    track({ "run.sh": "tsx --import tsx/esm start.ts target.ts\nrg name other.ts" }, [
      "start.ts",
      "target.ts",
      "other.ts",
    ]);
    expect(readRunRoots(root).files).toEqual(["start.ts"]);
  });

  it("returns Prisma's configuration and the seed it names when a command runs Prisma", () => {
    const files = {
      "db/package.json": manifest("@x/db", { postinstall: "prisma generate" }),
      "db/prisma.config.ts": 'export default { seed: "tsx seed.ts" };',
    };
    track(files, ["db/seed.ts"]);
    expect(readRunRoots(root).files).toEqual(["db/prisma.config.ts", "db/seed.ts"]);
  });

  it("returns nothing when the command is in a comment", () => {
    track({ "run.sh": "# node job.mjs\n" }, ["job.mjs"]);
    expect(readRunRoots(root).files).toEqual([]);
  });

  it("returns nothing from an environment file that holds a command", () => {
    track({ "tools/.env.example.sh": "node job.mjs\n" }, ["job.mjs"]);
    expect(readRunRoots(root)).toEqual({ files: [], errors: [] });
  });

  it("returns an error when a manifest is not JSON", () => {
    track({ "package.json": "{" });
    expect(readRunRoots(root).errors).toEqual(["package.json is not JSON"]);
  });

  it("returns an error when the directory is no repository", () => {
    expect(readRunRoots(root).errors[0]).toMatch(/^git ls-files failed in /);
  });
});
