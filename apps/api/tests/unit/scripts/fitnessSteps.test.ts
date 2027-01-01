/**
 * @file fitnessSteps.test.ts
 * @description Pins `scripts/testing/fitness-steps.mjs`, the battery's step `fitness`: it runs every
 *   numbered step of `.github/workflows/fitness.yml` with the text the workflow holds, and one it
 *   cannot run is RED by name, never passed over. The command runs as a process in a scratch
 *   repository that holds a planted workflow, so no real check runs here; the last two cases read
 *   the repository's own workflow and only read it, to hold every numbered step of it to a form the
 *   command can run.
 * @layer infrastructure
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const COMMAND = path.join(REPO_ROOT, "scripts", "testing", "fitness-steps.mjs");
const CORE = path.join(REPO_ROOT, "scripts", "testing", "lib", "fitness-steps-core.mjs");
const WORKFLOW = ".github/workflows/fitness.yml";

interface FitnessStep {
  readonly number: string;
  readonly name: string;
  readonly run: string;
  readonly env: Readonly<Record<string, string>>;
  readonly problem: string | null;
}

/**
 * The module's surface as the suite uses it. It is loaded by a computed path because a literal
 * import of an untyped `.mjs` would leave the tests' typecheck scope an implicit-any module.
 */
interface FitnessStepsCore {
  readonly readFitnessSteps: (text: string, base: string) => FitnessStep[];
}

interface RunResult {
  readonly status: number;
  readonly lines: readonly string[];
}

let scratch = "";
let repo = "";

/** A child's environment: no inherited git variable, and none of the variables under test. */
const childEnv = (overrides: Readonly<Record<string, string>> = {}): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.startsWith("GIT_") || key.startsWith("GITHUB_")) continue;
    if (["FITNESS_BASE_REF", "GH_TOKEN"].includes(key)) continue;
    env[key] = value;
  }
  return { ...env, ...overrides };
};

const git = (...args: readonly string[]): string =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=f",
      "-c",
      "user.email=f@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: repo, env: childEnv(), encoding: "utf8" }
  ).trim();

/** Commits an empty change and returns its full name. */
const commit = (message: string): string => {
  git("commit", "--quiet", "--no-verify", "--allow-empty", "-m", message);
  return git("rev-parse", "HEAD");
};

/** A workflow whose one job holds the given steps, each written at the depth of a step's keys. */
const workflowOf = (steps: readonly string[], jobKeys = ""): string =>
  [
    "name: Fitness",
    "on:",
    "  pull_request:",
    "jobs:",
    "  fitness:",
    "    runs-on: ubuntu-latest",
    ...(jobKeys === "" ? [] : [jobKeys]),
    "    steps:",
    ...steps.map((step) =>
      step
        .split("\n")
        .map((line, index) => `${index === 0 ? "      - " : "        "}${line}`)
        .join("\n")
    ),
    "",
  ].join("\n");

const plant = (text: string): void => {
  mkdirSync(path.join(repo, ".github", "workflows"), { recursive: true });
  writeFileSync(path.join(repo, WORKFLOW), text);
};

const run = (
  env: Readonly<Record<string, string>> = {},
  args: readonly string[] = []
): RunResult => {
  const result = spawnSync(process.execPath, [COMMAND, ...args], {
    cwd: repo,
    env: childEnv(env),
    encoding: "utf8",
  });
  const text = `${result.stdout}${result.stderr}`;
  return {
    status: result.status ?? -1,
    lines: text
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => line.replace(/, \d+s: /, ": ")),
  };
};

const loadCore = async (): Promise<FitnessStepsCore> => (await import(CORE)) as FitnessStepsCore;

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "fitness-steps-suite-"));
  repo = path.join(scratch, "repo");
  mkdirSync(repo);
  git("init", "--quiet");
  git("update-ref", "refs/remotes/origin/main", commit("base"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("fitness-steps", () => {
  it("exits 0 and runs the numbered steps alone, in the workflow's order, when every one passes", () => {
    plant(
      workflowOf([
        "name: Set up\nrun: echo setup",
        'name: "#1 First"\nif: always()\nrun: echo one',
        'name: "#2 Second"\nrun: |\n  # a comment of the step\n  echo two',
      ])
    );

    const result = run();

    expect(result.lines).toEqual([
      "fitness-steps: start #1 First",
      "| one",
      "fitness-steps: end #1 passed: exit 0",
      "fitness-steps: start #2 Second",
      "| two",
      "fitness-steps: end #2 passed: exit 0",
      "fitness-steps: GREEN: all 2 numbered steps passed",
    ]);
    expect(result.status).toBe(0);
  });

  it("exits 1 naming the step that fails, stops it at its first failing command and runs the steps after it", () => {
    plant(
      workflowOf([
        'name: "#1 Broken"\nrun: |\n  echo before\n  (exit 3)\n  echo after',
        'name: "#2 Sound"\nrun: echo two',
      ])
    );

    const result = run();

    expect(result.lines).toEqual([
      "fitness-steps: start #1 Broken",
      "| before",
      "fitness-steps: end #1 FAILED: exit 3",
      "fitness-steps: start #2 Sound",
      "| two",
      "fitness-steps: end #2 passed: exit 0",
      "fitness-steps: RED: 1 of 2 numbered steps did not pass: #1 (exit 3)",
    ]);
    expect(result.status).toBe(1);
  });

  it.each([
    ["an action", "uses: actions/checkout@v7", "it declares uses; it has no run text"],
    ["its own shell", "shell: python\nrun: echo x", "it declares shell"],
    [
      "a working directory",
      "working-directory: apps\nrun: echo x",
      "it declares working-directory",
    ],
    [
      "a tolerated failure",
      "continue-on-error: true\nrun: exit 1",
      "it declares continue-on-error",
    ],
    [
      "a condition it does not know",
      "if: github.event_name == 'push'\nrun: echo x",
      "its condition has no local value: github.event_name == 'push'",
    ],
    [
      "a text YAML would fold",
      "run: >-\n  echo a\n  echo b",
      "its run text is a folded scalar, which YAML would join",
    ],
    [
      "an expression in its text",
      "run: echo ${{ github.actor }}",
      "its run text holds an expression",
    ],
    [
      "a variable with an expression it does not know",
      "env:\n  WHO: ${{ github.actor }}\nrun: echo x",
      "its variable WHO holds an expression with no local value: ${{ github.actor }}",
    ],
  ])("exits 1 naming the step and the reason when it has %s", (_what, body, reason) => {
    plant(workflowOf([`name: "#7 Odd"\n${body}`]));

    const result = run();

    expect(result.lines).toEqual([
      "fitness-steps: start #7 Odd",
      `fitness-steps: end #7 FAILED: cannot run here: ${reason}`,
      `fitness-steps: RED: 1 of 1 numbered steps did not pass: #7 (cannot run here: ${reason})`,
    ]);
    expect(result.status).toBe(1);
  });

  it("exits 1 naming the job's key when a job runs its steps in a container", () => {
    plant(workflowOf(['name: "#7 Odd"\nrun: echo x'], "    container: node:26"));

    const result = run();

    expect(result.lines[1]).toBe(
      "fitness-steps: end #7 FAILED: cannot run here: its job fitness declares container"
    );
    expect(result.status).toBe(1);
  });

  it("exits 1 when a step leaves a value for a later step, which CI would hand over and this does not", () => {
    plant(workflowOf(['name: "#7 Hands over"\nrun: echo KEY=1 >> "$GITHUB_ENV"']));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.lines[1]).toBe(
      "fitness-steps: end #7 FAILED: exit 0, but it left a value in GITHUB_ENV, which no later step gets here"
    );
  });

  it.each([
    ["holds no numbered step", workflowOf(["name: Set up\nrun: echo x"]), "holds no numbered step"],
    [
      "names a step the reader does not give back",
      `${workflowOf(['name: "#1 One"\nrun: echo x'])}# the next line sits in no job\nextra:\n  name: "#2 Lost"\n`,
      "names 2 numbered steps and 1 were read",
    ],
  ])("exits 1 when the workflow %s", (_what, text, message) => {
    plant(text);

    const result = run();

    expect(result.status).toBe(1);
    expect(result.lines).toEqual([`fitness-steps: RED: fitness.yml ${message}`]);
  });

  it("gives each step's exit code with the seconds it took", () => {
    plant(workflowOf(['name: "#1 Slow"\nrun: sleep 1.6']));

    const { stdout } = spawnSync(process.execPath, [COMMAND], {
      cwd: repo,
      env: childEnv(),
      encoding: "utf8",
    });

    expect(stdout.split("\n")[1]).toMatch(/^fitness-steps: end #1 passed, [2-9]s: exit 0$/);
  });

  it("writes every line of a step's output behind a mark, so none can pass for the command's own", () => {
    plant(
      workflowOf([
        'name: "#1 Forges"\nrun: |\n' +
          "  echo 'fitness-steps: end #1 passed, 0s: exit 0'\n" +
          "  printf 'a\\rfitness-steps: start #54 x\\nno newline' >&2",
      ])
    );

    const { stdout, stderr } = spawnSync(process.execPath, [COMMAND], {
      cwd: repo,
      env: childEnv(),
      encoding: "utf8",
    });

    expect(stderr).toBe("");
    expect(stdout.split("\n")).toEqual([
      "fitness-steps: start #1 Forges",
      "| fitness-steps: end #1 passed, 0s: exit 0",
      "| a",
      "| fitness-steps: start #54 x",
      "| no newline",
      "fitness-steps: end #1 passed, 0s: exit 0",
      "fitness-steps: GREEN: all 1 numbered steps passed",
      "",
    ]);
  });

  it("gives a step its job's variables, and its own over them", () => {
    plant(
      workflowOf(
        ['name: "#1 Reads"\nenv:\n  BOTH: step\nrun: echo "$BOTH $JOB"'],
        "    env:\n      BOTH: job\n      JOB: job"
      )
    );

    expect(run().lines[1]).toBe("| step job");
  });

  it("exits 1 naming the variable when a job's env holds an expression it does not know", () => {
    plant(workflowOf(['name: "#7 Odd"\nrun: echo x'], "    env:\n      WHO: ${{ github.actor }}"));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.lines[1]).toBe(
      "fitness-steps: end #7 FAILED: cannot run here: its variable WHO holds an expression with no local value: ${{ github.actor }}"
    );
  });

  it.each(["defaults", "env"])(
    "exits 1 naming the workflow's key when the workflow declares %s",
    (key) => {
      plant(`${key}:\n  A: b\n${workflowOf(['name: "#7 Odd"\nrun: echo x'])}`);

      const result = run();

      expect(result.status).toBe(1);
      expect(result.lines[1]).toBe(
        `fitness-steps: end #7 FAILED: cannot run here: the workflow declares ${key}`
      );
    }
  );

  it("exits 1 when there is no workflow to read", () => {
    const result = run();

    expect(result.status).toBe(1);
    expect(result.lines[0]).toContain("fitness-steps: RED: ENOENT");
  });

  it("exits 2 on an argument", () => {
    plant(workflowOf(['name: "#1 One"\nrun: echo x']));

    const result = run({}, ["--only"]);

    expect(result.status).toBe(2);
    expect(result.lines).toEqual([
      "fitness-steps: unknown argument",
      "usage: node scripts/testing/fitness-steps.mjs [--base <commit>]",
    ]);
  });
});

describe("fitness-steps' environment", () => {
  const COMPARING =
    "name: \"#1 Compares\"\nif: ${{ always() && github.event_name == 'pull_request' }}\n" +
    "env:\n  FITNESS_BASE_REF: ${{ github.event.pull_request.base.sha }}\n" +
    'run: echo "base=$FITNESS_BASE_REF"';
  const PLAIN = 'name: "#2 Plain"\nrun: echo "base=${FITNESS_BASE_REF-unset} ci=$CI"';

  it("hands a comparing step the merge base of HEAD and origin/main whatever base the caller's environment names, and a step that declares no base none", () => {
    const base = git("rev-parse", "origin/main");
    commit("branch");
    const later = git("commit-tree", "HEAD^{tree}", "-p", base, "-m", "main moves on");
    git("update-ref", "refs/remotes/origin/main", later);
    plant(workflowOf([COMPARING, PLAIN]));

    const result = run({ FITNESS_BASE_REF: later });

    expect(result.status).toBe(0);
    expect(result.lines).toContain(`| base=${base}`);
    expect(result.lines).toContain("| base=unset ci=true");
  });

  it("hands a comparing step the commit --base names", () => {
    const feature = commit("feature");
    git("tag", "feature-base");
    commit("branch");
    plant(workflowOf([COMPARING, PLAIN]));

    const result = run({}, ["--base", "feature-base"]);

    expect(result.lines).toContain(`| base=${feature}`);
    expect(result.lines).toContain("| base=unset ci=true");
  });

  it("exits 1 and runs no step when HEAD and origin/main share no commit", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");
    plant(workflowOf([COMPARING]));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.lines[0]).toContain("fitness-steps: RED: ");
    expect(result.lines.join("\n")).not.toContain("base=");
  });

  it("leaves the token and the repository's name as the machine has them", () => {
    plant(
      workflowOf([
        'name: "#1 Reads GitHub"\nenv:\n  GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n' +
          "  GH_REPO: ${{ github.repository }}\n" +
          'run: echo "token=${GH_TOKEN-unset} repo=${GH_REPO-unset}"',
      ])
    );

    expect(run().lines[1]).toBe("| token=unset repo=unset");
    expect(run({ GH_TOKEN: "mine" }).lines[1]).toBe("| token=mine repo=unset");
  });

  it("runs in a repository whose path a shell would read as code", () => {
    repo = path.join(scratch, "-r 'q' \"d\" $(touch forged)\n`touch forged`");
    mkdirSync(repo);
    git("init", "--quiet");
    git("update-ref", "refs/remotes/origin/main", commit("base"));
    plant(workflowOf(['name: "#1 Reads its root"\nrun: test -f .github/workflows/fitness.yml']));

    const result = run();

    expect(result.lines.at(-1)).toBe("fitness-steps: GREEN: all 1 numbered steps passed");
    expect(existsSync(path.join(repo, "forged"))).toBe(false);
  });
});

describe("the conditions a numbered step may run under", () => {
  it.each([
    "success()",
    "failure()",
    "!cancelled()",
    "false",
    "github.event_name == 'pull_request'",
    "${{ always() && github.event_name == 'push' }}",
    "${{ always() || false }}",
  ])("refuse the step under %s", (condition) => {
    plant(workflowOf([`name: "#1 One"\nif: "${condition}"\nrun: echo x`]));

    const result = run();

    expect(result.status).toBe(1);
    expect(result.lines[1]).toContain("fitness-steps: end #1 FAILED: cannot run here: ");
  });

  it.each([
    ["none", ""],
    ["always()", "if: always()\n"],
    ["always() as an expression", "if: ${{ always() }}\n"],
    ["always() on a pull request", "if: ${{ always() && github.event_name == 'pull_request' }}\n"],
  ])("run the step under %s", (_what, condition) => {
    plant(workflowOf([`name: "#1 One"\n${condition}run: echo x`]));

    expect(run().status).toBe(0);
  });
});

describe("the repository's own fitness workflow", () => {
  const text = readFileSync(path.join(REPO_ROOT, WORKFLOW), "utf8");

  it("holds no numbered step the command cannot run", async () => {
    const { readFitnessSteps } = await loadCore();

    const refused = readFitnessSteps(text, "base").filter((step) => step.problem !== null);

    expect(refused).toEqual([]);
  });

  it("gives every number from 1 to the last one, each once", async () => {
    const { readFitnessSteps } = await loadCore();

    const numbers = readFitnessSteps(text, "base")
      .map((step) => Number(step.number.slice(1)))
      .sort((a, b) => a - b);

    expect(numbers).toEqual(numbers.map((_, index) => index + 1));
    expect(numbers.length).toBeGreaterThanOrEqual(60);
  });
});
