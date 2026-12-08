/**
 * @file gitEnvironment.test.ts
 * @description Pins `scripts/testing/lib/git-environment.mjs`, the environment the gates run git
 *   in: it drops every variable git reads as local to one repository, the list
 *   `git rev-parse --local-env-vars` prints, held here against the git of the machine that runs the
 *   suite, so a variable a later git adds turns this suite red instead of passing in silence; and
 *   it keeps every other variable.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

interface GitEnvironmentModule {
  readonly gitEnvironment: (environment?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

const { gitEnvironment } = (await import(
  path.join(REPO_ROOT, "scripts/testing/lib/git-environment.mjs")
)) as GitEnvironmentModule;

/** What git prints for `--local-env-vars`: one name per line. */
const localVariables = (): string[] =>
  execFileSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "");

/** Each variable git lists as local, set to a path of another repository. */
const foreignVariables = (): NodeJS.ProcessEnv =>
  Object.fromEntries(localVariables().map((name) => [name, `/elsewhere/${name}`]));

const makeEnvironment = (overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: "/usr/bin",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "A role",
  ...overrides,
});

let environment = makeEnvironment();

beforeEach(() => {
  environment = makeEnvironment();
});

describe("gitEnvironment", () => {
  it("drops every variable git lists as local to a repository on this machine", () => {
    const foreign = foreignVariables();

    const result = gitEnvironment(foreign);

    expect(result).toStrictEqual({});
  });

  it("keeps every variable git does not list as local to a repository", () => {
    const foreign = foreignVariables();

    const result = gitEnvironment({ ...environment, ...foreign });

    expect(result).toStrictEqual(environment);
  });
});
