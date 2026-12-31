/**
 * @file batteryModes.test.ts
 * @description Pins the modes of `scripts/testing/battery.sh`: the full battery, the static mode
 *   (`--static`) and the listing (`--list`). Every step is declared once in the script with its
 *   kind, `static` or `suite`; the full battery runs every declared step, and the static mode runs
 *   the static ones alone, with the same commands and in the same order, and certifies nothing.
 *
 *   A static run is judged by the full verdict's own rules (`battery-verdict.mjs`): a step that
 *   exits non-zero or a warning line in any static log makes it RED.
 *
 *   The suite runs the script itself and reads its stdout, stderr and exit code, and reads the
 *   script's text only to compare the listing with the declarations. No real gate ever runs: the
 *   listing runs nothing, the refusals exit before the first step, and a static run gets a
 *   `timeout` on its PATH that records each call, may print a line into a step's log, and runs
 *   nothing. A full run gets the same `timeout`, which runs the two story steps' commands alone,
 *   and a `pnpm` that records each call and runs nothing, so the story steps run around it and no
 *   other step runs at all; one case also gets an `rm` that refuses one portal's cache and hands
 *   every other deletion to the real `rm`. Each run happens in a scratch repository holding a copy
 *   of the real verdict module and a `battery-state.mjs` that leaves a marker if anything calls it.
 *   All state lives under a temp dir, and no case reads the real environment file: a full run gets
 *   an empty one of its own.
 * @layer infrastructure
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  collectionOf,
  readMapping,
  readSequence,
  scalarOf,
} from "../../../../../scripts/testing/lib/workflow-yaml.mjs";

const REPO_ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const BATTERY_SCRIPT = path.join(REPO_ROOT, "scripts", "testing", "battery.sh");

const USAGE = "usage: scripts/testing/battery.sh [--static] [--list] [<worktree>]";

/** The steps that need no test environment and run no product test suite, in the script's order. */
const STATIC_STEPS = [
  "install",
  "hooks",
  "audit",
  "holds",
  "engines",
  "lint",
  "format",
  "typecheck",
  "syncpack",
  "dedupe",
  "knip",
  "duplicates",
  "stories-gate",
  "architecture",
  "fitness",
] as const;

/** The steps only the full battery runs, in the script's order. */
const SUITE_STEPS = [
  "stories",
  "stories-admin",
  "scripts",
  "errors-plugin",
  "packages",
  "api-common",
  "workers",
  "admin",
  "client",
  "api",
  "repeat",
  "tier",
] as const;

const VERDICT_MODULE = path.join(REPO_ROOT, "scripts", "testing", "battery-verdict.mjs");
const FITNESS_CORE = path.join(REPO_ROOT, "scripts/testing/lib/fitness-steps-core.mjs");
const STATIC_MODULE = path.join(REPO_ROOT, "scripts", "testing", "battery-static.mjs");

/** The command of the lint step, as the stand-in `timeout` receives it after its own arguments. */
const LINT_COMMAND = "pnpm lint --max-warnings 0";

/**
 * Stands in for `timeout`: it records the command it was handed and runs nothing. When that command
 * holds STUB_RUN_ON it runs it in its own place, past its own two arguments; when it holds
 * STUB_PRINT_ON it prints STUB_PRINT, which lands in the step's log, when it holds STUB_SLOW_ON it
 * takes over a second, and when it holds STUB_FAIL_ON it exits 1, so one step can run, carry a
 * line, take time or fail.
 */
const STUB_TIMEOUT = `#!/bin/sh
printf '%s\\n' "$*" >>"$STUB_CALLS"
if [ -n "\${STUB_RUN_ON:-}" ]; then
  case "$*" in
    *"$STUB_RUN_ON"*) shift 2; exec "$@" ;;
  esac
fi
if [ -n "\${STUB_PRINT_ON:-}" ]; then
  case "$*" in
    *"$STUB_PRINT_ON"*) printf '%s\\n' "$STUB_PRINT" ;;
  esac
fi
if [ -n "\${STUB_SLOW_ON:-}" ]; then
  case "$*" in
    *"$STUB_SLOW_ON"*) sleep 1.1 ;;
  esac
fi
if [ -n "\${STUB_FAIL_ON:-}" ]; then
  case "$*" in
    *"$STUB_FAIL_ON"*) exit 1 ;;
  esac
fi
exit 0
`;

/**
 * Stands in for `pnpm` in a full run: it records its arguments and whether each portal's stale
 * Storybook dependency cache is still on disk at that moment, runs nothing, and exits 1 when its
 * arguments hold STUB_PNPM_FAIL_ON.
 */
const STUB_PNPM = `#!/bin/sh
cache() {
  if [ -e "$1/node_modules/.cache/storybook/stale" ]; then echo "$1 cache kept"; else echo "$1 cache gone"; fi
}
printf '%s; %s; %s\\n' "$*" "$(cache apps/client)" "$(cache apps/admin)" >>"$STUB_PNPM_CALLS"
if [ -n "\${STUB_PNPM_FAIL_ON:-}" ]; then
  case "$*" in
    *"$STUB_PNPM_FAIL_ON"*) exit 1 ;;
  esac
fi
exit 0
`;

/**
 * Stands in for `rm` in a full run: it records its arguments; when they hold STUB_RM_FAIL_ON it
 * prints the refusal `rm` prints and exits 1, and otherwise it hands them to the real `rm`,
 * STUB_REAL_RM, so every other deletion of the run still happens.
 */
const STUB_RM = `#!/bin/sh
printf '%s\\n' "$*" >>"$STUB_RM_CALLS"
if [ -n "\${STUB_RM_FAIL_ON:-}" ]; then
  case "$*" in
    *"$STUB_RM_FAIL_ON"*)
      echo "rm: cannot remove '$STUB_RM_FAIL_ON': Permission denied" >&2
      exit 1
      ;;
  esac
fi
exec "$STUB_REAL_RM" "$@"
`;

/** Stands in for the verdict writer in the scratch repository: a call leaves a marker where the real one writes. */
const MARKER_STATE_SCRIPT = `import { mkdirSync, writeFileSync } from "node:fs";
mkdirSync(".claude/state/battery", { recursive: true });
writeFileSync(".claude/state/battery/called", "battery-state.mjs was called\\n");
`;

interface Declaration {
  readonly kind: string;
  readonly name: string;
}

interface RunResult {
  readonly status: number;
  readonly stdout: string;
  readonly stderr: string;
}

interface RunOptions {
  readonly cwd?: string;
  readonly script?: string;
  readonly env?: Readonly<Record<string, string>>;
}

let scratchRoot = "";

beforeEach(() => {
  scratchRoot = mkdtempSync(path.join(tmpdir(), "battery-modes-"));
});

afterEach(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

/** An environment for a child process: no inherited git or battery variable, and no environment file. */
const childEnv = (overrides: Readonly<Record<string, string>> = {}): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined || key.startsWith("GIT_") || key.startsWith("BATTERY_")) continue;
    env[key] = value;
  }
  env["BATTERY_ENV_FILE"] = path.join(scratchRoot, "no-environment-file");
  return { ...env, ...overrides };
};

const runBattery = (args: readonly string[], options: RunOptions = {}): RunResult => {
  const result = spawnSync("bash", [options.script ?? BATTERY_SCRIPT, ...args], {
    cwd: options.cwd ?? REPO_ROOT,
    env: childEnv(options.env),
    encoding: "utf8",
  });
  return { status: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

const lines = (text: string): string[] => text.split("\n").filter((line) => line !== "");

/** The script's step declarations, read from its text, in order. */
const declaredSteps = (): Declaration[] => {
  const declarations: Declaration[] = [];
  for (const line of readFileSync(BATTERY_SCRIPT, "utf8").split("\n")) {
    const declaration = /^\s*step\s+(\S+)\s+(?:-C\s+\S+\s+)?(\S+)/.exec(line);
    if (declaration?.[1] === undefined || declaration[2] === undefined) continue;
    declarations.push({ kind: declaration[1], name: declaration[2] });
  }
  return declarations;
};

/** The whole command of one step's declaration, its continued lines joined by a space. */
const declarationOf = (name: string): string => {
  const text = readFileSync(BATTERY_SCRIPT, "utf8").replace(/\\\n\s*/g, "");
  const found = lines(text)
    .map((line) => line.trim())
    .filter((line) => new RegExp(`^step\\s+\\S+\\s+(?:-C\\s+\\S+\\s+)?${name}\\s`).test(line));
  expect(found).toHaveLength(1);
  return found[0] ?? "";
};

const plannedSteps = (): number => {
  const match = /^PLANNED_STEPS=(\d+)$/m.exec(readFileSync(BATTERY_SCRIPT, "utf8"));
  if (match?.[1] === undefined) throw new Error("battery.sh declares no PLANNED_STEPS");
  return Number(match[1]);
};

const git = (cwd: string, args: readonly string[]): string =>
  execFileSync("git", [...args], { cwd, env: childEnv(), encoding: "utf8" }).trim();

/** The author a scratch commit carries, with signing off, so no machine setting can refuse it. */
const IDENTITY = [
  "-c",
  "user.name=battery",
  "-c",
  "user.email=battery@example.invalid",
  "-c",
  "commit.gpgsign=false",
] as const;

/**
 * A committed scratch repository holding the real verdict and static-result modules, which a
 * static run reads its logs with, and a marker in place of the verdict writer.
 */
const createRepository = (): string => {
  const repo = path.join(scratchRoot, "repo");
  mkdirSync(path.join(repo, "scripts", "testing"), { recursive: true });
  // The directory the api package's steps start in; git tracks no empty directory.
  mkdirSync(path.join(repo, "apps", "api"), { recursive: true });
  writeFileSync(path.join(repo, "scripts", "testing", "battery-state.mjs"), MARKER_STATE_SCRIPT);
  copyFileSync(VERDICT_MODULE, path.join(repo, "scripts", "testing", "battery-verdict.mjs"));
  copyFileSync(STATIC_MODULE, path.join(repo, "scripts", "testing", "battery-static.mjs"));
  git(repo, ["init", "--quiet"]);
  git(repo, ["add", "."]);
  git(repo, [...IDENTITY, "commit", "--quiet", "--no-verify", "-m", "fixture"]);
  git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
  return repo;
};

const makeDirty = (repo: string): void => {
  writeFileSync(path.join(repo, "untracked.txt"), "not committed\n");
};

/** Runs `--static` on the repository with the recording `timeout` first on PATH. */
const runStatic = (repo: string, env: Readonly<Record<string, string>> = {}): RunResult => {
  const bin = path.join(scratchRoot, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "timeout"), STUB_TIMEOUT, { mode: 0o755 });
  return runBattery(["--static", repo], {
    cwd: repo,
    env: {
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      STUB_CALLS: path.join(scratchRoot, "timeout-calls.txt"),
      ...env,
    },
  });
};

const lastLine = (text: string): string => lines(text).at(-1) ?? "";

/** Each portal's directory, holding a stale Storybook dependency cache in the story-step cases. */
const PORTAL_DIRS = ["apps/client", "apps/admin"] as const;

/**
 * Leaves in each portal a Storybook dependency cache holding a marker file, as a run before a story's
 * first import of a dependency leaves it, and keeps it out of git's status, as the real ignore file
 * keeps every `node_modules/`, so the full battery still sees a clean tree.
 */
const plantStaleCaches = (repo: string): void => {
  appendFileSync(path.join(repo, ".git", "info", "exclude"), "node_modules/\n");
  for (const dir of PORTAL_DIRS) {
    const cache = path.join(repo, dir, "node_modules", ".cache", "storybook");
    mkdirSync(cache, { recursive: true });
    writeFileSync(path.join(cache, "stale"), "built before a story's first import\n");
  }
};

/**
 * Runs the full battery on the repository with the recording `timeout` and `pnpm` first on PATH,
 * an empty environment file and its logs under the scratch directory; `timeout` runs the story
 * steps' commands alone.
 */
const runFull = (repo: string, env: Readonly<Record<string, string>> = {}): RunResult => {
  const bin = path.join(scratchRoot, "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(path.join(bin, "timeout"), STUB_TIMEOUT, { mode: 0o755 });
  writeFileSync(path.join(bin, "pnpm"), STUB_PNPM, { mode: 0o755 });
  const envFile = path.join(scratchRoot, "battery-env");
  writeFileSync(envFile, "");
  return runBattery([repo], {
    cwd: repo,
    env: {
      PATH: `${bin}:${process.env["PATH"] ?? ""}`,
      STUB_CALLS: path.join(scratchRoot, "timeout-calls.txt"),
      STUB_PNPM_CALLS: path.join(scratchRoot, "pnpm-calls.txt"),
      STUB_RUN_ON: "test:stories",
      BATTERY_ENV_FILE: envFile,
      BATTERY_OUT: path.join(scratchRoot, "full-logs"),
      ...env,
    },
  });
};

/** The rows `steps.tsv` of a full run holds for the named steps. */
const stepRows = (...names: readonly string[]): string[] =>
  lines(readFileSync(path.join(scratchRoot, "full-logs", "steps.tsv"), "utf8")).filter((row) =>
    names.includes(row.split("\t")[0] ?? "")
  );

/** The two story steps' names and exit codes, without the seconds each took. */
const storyStepRows = (): string[] =>
  stepRows("stories", "stories-admin").map((row) => row.split("\t").slice(0, 2).join("\t"));

describe("battery.sh --list", () => {
  it("prints the names of the script's step declarations, in order, when --list is given alone", () => {
    const result = runBattery(["--list"]);

    expect(result.status).toBe(0);
    expect(lines(result.stdout)).toEqual(declaredSteps().map((step) => step.name));
  });

  it("prints as many names as PLANNED_STEPS, which is 27, when --list is given alone", () => {
    const result = runBattery(["--list"]);

    expect(lines(result.stdout)).toHaveLength(plannedSteps());
    expect(plannedSteps()).toBe(27);
  });

  it("prints the static steps in the script's order when --static --list is given", () => {
    const result = runBattery(["--static", "--list"]);
    const declaredStatic = declaredSteps()
      .filter((step) => step.kind === "static")
      .map((step) => step.name);

    expect(result.status).toBe(0);
    expect(lines(result.stdout)).toEqual([...STATIC_STEPS]);
    expect(declaredStatic).toEqual([...STATIC_STEPS]);
  });

  it("returns listings that differ by exactly the suite steps when both modes are listed", () => {
    const full = lines(runBattery(["--list"]).stdout);
    const staticOnly = lines(runBattery(["--static", "--list"]).stdout);

    expect(full.filter((name) => !staticOnly.includes(name))).toEqual([...SUITE_STEPS]);
    expect(full.filter((name) => staticOnly.includes(name))).toEqual(staticOnly);
  });

  it("declares errors-plugin right after scripts as a suite step that runs the errors plugin's own suite", () => {
    const steps = declaredSteps();
    const at = steps.findIndex((step) => step.name === "errors-plugin");

    expect(steps[at]).toEqual({ kind: "suite", name: "errors-plugin" });
    expect(steps[at - 1]).toEqual({ kind: "suite", name: "scripts" });
  });

  it.each([
    ["install", "static install pnpm install --frozen-lockfile --offline"],
    [
      "hooks",
      "static hooks python3 -m unittest discover -s .claude/hooks-py/tests -t .claude/hooks-py",
    ],
    ["audit", "static audit pnpm audit --audit-level low"],
    ["holds", "static holds node scripts/testing/holds-gate.mjs"],
    ["engines", "static engines node scripts/testing/engines-node-gate.mjs"],
    ["lint", "static lint pnpm lint --max-warnings 0"],
    ["format", "static format pnpm format:check"],
    [
      "typecheck",
      "static typecheck env NODE_OPTIONS=--max-old-space-size=6144 pnpm exec turbo run typecheck --concurrency=1",
    ],
    [
      "syncpack",
      "static syncpack pnpm exec syncpack lint --dependency-types prod,dev,peer,overrides",
    ],
    ["dedupe", "static dedupe node scripts/testing/red-check.mjs --gate dedupe"],
    ["knip", "static knip node scripts/knip-ratchet.mjs"],
    ["duplicates", "static duplicates pnpm check:duplicates"],
    ["stories-gate", "static stories-gate pnpm check:stories"],
    ["architecture", "static architecture pnpm check:architecture"],
    ["fitness", 'static fitness node scripts/testing/fitness-steps.mjs --base "$BASE"'],
    ["stories", 'suite stories bash -c "$(stories_command @apps/client stories apps/client)"'],
    [
      "stories-admin",
      'suite stories-admin bash -c "$(stories_command @apps/admin stories-admin apps/admin)"',
    ],
    [
      "scripts",
      "suite -C apps/api scripts pnpm exec vitest run --config vitest.scripts.config.ts " +
        '--reporter=default --reporter=json --outputFile.json="$OUT/scripts.json"',
    ],
    ["errors-plugin", "suite errors-plugin pnpm --filter @packages/eslint-plugin-errors test"],
    [
      "packages",
      "suite packages pnpm exec turbo run test --continue --force --log-order=grouped " +
        "--log-prefix=none '--filter=!@apps/api' '--filter=!@apps/admin' '--filter=!@apps/client' " +
        "'--filter=!@apps/workers' '--filter=!@packages/api-common' " +
        "'--filter=!@packages/eslint-plugin-errors'",
    ],
    ["api-common", "suite api-common pnpm --filter @packages/api-common test"],
    ["workers", "suite workers pnpm --filter @apps/workers test"],
    ["admin", "suite admin pnpm --filter @apps/admin test"],
    ["client", "suite client pnpm --filter @apps/client test"],
    [
      "api",
      "suite -C apps/api api env NODE_OPTIONS=--max-old-space-size=4096 pnpm exec vitest run " +
        '--reporter=default --reporter=json --outputFile.json="$OUT/api.json"',
    ],
    [
      "repeat",
      "suite repeat env NODE_OPTIONS=--max-old-space-size=4096 node scripts/testing/battery-repeat.mjs " +
        '--base "$BASE"',
    ],
    ["tier", "suite -C apps/api tier env TIER=pr-integration bash scripts/run-tests.sh"],
  ])("runs exactly its command in the step %s", (name, declaration) => {
    expect(declarationOf(name)).toBe(`step ${declaration}`);
  });

  it("declares packages as the command of CI's Package Tests job, forced, without the packages another step runs", () => {
    const workflow = readMapping(
      readFileSync(path.join(REPO_ROOT, ".github/workflows/ci.yml"), "utf8").split("\n"),
      "ci.yml"
    );
    const jobs = readMapping(collectionOf(workflow, "jobs"), "ci.yml > jobs");
    const job = readMapping(collectionOf(jobs, "test-packages"), "ci.yml > jobs > test-packages");
    const commands = readSequence(collectionOf(job, "steps"), "test-packages > steps")
      .map((step) => scalarOf(readMapping(step, "step"), "run") ?? "")
      .filter((command) => command.includes("turbo run test"));
    const ciWords = (commands[0] ?? "").split(/\s+/);
    const words = declarationOf("packages").replaceAll("'", "").split(/\s+/);
    const added = words.filter((word) => !ciWords.includes(word));
    const excluded = added.filter((word) => word.startsWith("--filter=!"));

    expect(commands).toHaveLength(1);
    expect(ciWords.filter((word) => !words.includes(word))).toEqual([]);
    expect(added.filter((word) => !excluded.includes(word))).toEqual([
      "step",
      "suite",
      "packages",
      "--force",
      "--log-order=grouped",
      "--log-prefix=none",
    ]);
    const runElsewhere = readFileSync(BATTERY_SCRIPT, "utf8")
      .split("\n")
      .map((line) => /^\s*step suite \S+ pnpm --filter (\S+) test$/.exec(line)?.[1] ?? "")
      .filter((name) => name !== "" && !ciWords.includes(`--filter=!${name}`));
    expect(excluded).toEqual(runElsewhere.map((name) => `--filter=!${name}`).sort());
  });

  it("declares no step whose gate a numbered step of the fitness workflow runs", async () => {
    const { readFitnessSteps } = (await import(FITNESS_CORE)) as {
      readFitnessSteps: (text: string, base: string) => { readonly run: string }[];
    };
    const { scripts } = JSON.parse(readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      scripts: Readonly<Record<string, string>>;
    };
    /** The gate scripts a command starts, through the root manifest's own `check:*` names. */
    const gatesOf = (command: string): string[] => {
      const expanded = command.replace(
        /\bpnpm (check:[\w-]+)/g,
        (whole, name: string) => scripts[name] ?? whole
      );
      return expanded.match(/scripts\/[\w./-]+\.mjs/g) ?? [];
    };
    const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/fitness.yml"), "utf8");
    const numbered = new Set(readFitnessSteps(workflow, "base").flatMap(({ run }) => gatesOf(run)));
    const twice = declaredSteps()
      .map(({ name }) => name)
      .filter((name) => gatesOf(declarationOf(name)).some((gate) => numbered.has(gate)));

    expect(numbered).toContain("scripts/testing/coverage-floor-gate.mjs");
    expect(numbered).toContain("scripts/testing/ledger.mjs");
    expect(twice).toEqual([]);
  });

  it("prints the listing with exit 0 when the tree is dirty and no environment file exists", () => {
    const repo = createRepository();
    makeDirty(repo);

    const result = runBattery(["--list", repo], { cwd: repo });

    expect(result.status).toBe(0);
    expect(lines(result.stdout)).toEqual(declaredSteps().map((step) => step.name));
  });

  it("returns exit 2 naming both counts when a declared step is dropped and PLANNED_STEPS is not lowered", () => {
    const text = readFileSync(BATTERY_SCRIPT, "utf8");
    const dropped = text.replace(/^ {2}step static knip .*\n/m, "");
    expect(dropped).not.toBe(text);
    const copy = path.join(scratchRoot, "battery.sh");
    writeFileSync(copy, dropped);

    const result = runBattery(["--list"], { script: copy });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(lastLine(result.stderr)).toBe(
      "battery: 26 steps are declared and PLANNED_STEPS says 27"
    );
  });

  it("returns exit 2 naming the missing kind when a step declaration names no kind", () => {
    const text = readFileSync(BATTERY_SCRIPT, "utf8");
    const broken = text.replace("step static lint pnpm lint", "step lint pnpm lint");
    if (broken === text) {
      throw new Error("battery.sh no longer declares `step static lint pnpm lint`");
    }
    const copy = path.join(scratchRoot, "battery.sh");
    writeFileSync(copy, broken);

    const result = runBattery(["--list"], { script: copy });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("each step declares 'static' or 'suite'");
  });
});

describe("battery.sh arguments", () => {
  it("returns exit 2 and the usage naming both flags when a flag is unknown", () => {
    const result = runBattery(["--bogus"]);

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(lastLine(result.stderr)).toBe(USAGE);
  });

  it("returns exit 2 and the usage when two worktrees are given", () => {
    const result = runBattery(["one", "two"]);

    expect(result.status).toBe(2);
    expect(lastLine(result.stderr)).toBe(USAGE);
  });

  it("returns exit 2 and the usage when a flag is repeated", () => {
    const result = runBattery(["--static", "--static", "--list"]);

    expect(result.status).toBe(2);
    expect(lastLine(result.stderr)).toBe(USAGE);
  });
});

describe("battery.sh full run", () => {
  it("returns exit 2 and the environment refusal when the full battery has no environment file", () => {
    const repo = createRepository();

    const result = runBattery([repo], { cwd: repo });

    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("battery: environment file not found:");
  });

  it("returns exit 2 and the dirty-tree refusal when the full battery runs on a dirty tree", () => {
    const repo = createRepository();
    makeDirty(repo);
    const envFile = path.join(scratchRoot, "battery-env");
    writeFileSync(envFile, "");

    const result = runBattery([repo], { cwd: repo, env: { BATTERY_ENV_FILE: envFile } });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "battery: the tree is not clean, and a battery certifies a commit:"
    );
  });
});

describe("battery.sh base", () => {
  /** The scratch repository, one commit ahead of a main branch that moved on without it. */
  const divergedRepository = (): { readonly repo: string; readonly mergeBase: string } => {
    const repo = createRepository();
    const mergeBase = git(repo, ["rev-parse", "HEAD"]);
    const later = git(repo, [
      ...IDENTITY,
      "commit-tree",
      "HEAD^{tree}",
      "-p",
      "HEAD",
      "-m",
      "main moves on",
    ]);
    git(repo, ["update-ref", "refs/remotes/origin/main", later]);
    git(repo, [...IDENTITY, "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "branch"]);
    return { repo, mergeBase };
  };
  const callsWith = (text: string): string[] =>
    lines(readFileSync(path.join(scratchRoot, "timeout-calls.txt"), "utf8")).filter((call) =>
      call.includes(text)
    );

  it("hands every comparing step the merge base of HEAD and origin/main, whatever the caller's environment names, and records it", () => {
    const { repo, mergeBase } = divergedRepository();
    writeFileSync(
      path.join(repo, "scripts", "testing", "battery-state.mjs"),
      'import { writeFileSync } from "node:fs";\n' +
        `writeFileSync(${JSON.stringify(path.join(scratchRoot, "state-arguments.json"))}, JSON.stringify(process.argv.slice(2)));\n`
    );
    git(repo, ["add", "."]);
    git(repo, [...IDENTITY, "commit", "--quiet", "--no-verify", "-m", "state"]);

    runFull(repo, { FITNESS_BASE_REF: "HEAD" });

    const state = JSON.parse(
      readFileSync(path.join(scratchRoot, "state-arguments.json"), "utf8")
    ) as string[];
    expect(callsWith("fitness-steps.mjs")).toEqual([
      `--kill-after=30 3600 node scripts/testing/fitness-steps.mjs --base ${mergeBase}`,
    ]);
    expect(callsWith("battery-repeat.mjs")[0]).toContain(`battery-repeat.mjs --base ${mergeBase}`);
    expect(state[state.indexOf("--base") + 1]).toBe(mergeBase);
    expect(state[state.indexOf("--expected-steps") + 1]).toBe(
      declaredSteps()
        .map(({ name }) => name)
        .join(",")
    );
  });

  it("returns exit 2 before any step when HEAD and origin/main share no commit", () => {
    const repo = createRepository();
    git(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);

    const result = runStatic(repo);

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("battery: HEAD and origin/main have no merge base");
    expect(existsSync(path.join(scratchRoot, "timeout-calls.txt"))).toBe(false);
  });
});

describe("battery.sh --static run", () => {
  it("prints STATIC GREEN with the step count and exits 0 when every static step exits 0 and no environment file exists", () => {
    const repo = createRepository();

    const result = runStatic(repo);

    expect(result.status).toBe(0);
    expect(lastLine(result.stdout)).toBe(
      `STATIC GREEN: all ${STATIC_STEPS.length} static steps exited 0 and no log holds a warning line; a static run certifies nothing`
    );
    expect(lines(readFileSync(path.join(scratchRoot, "timeout-calls.txt"), "utf8"))).toHaveLength(
      STATIC_STEPS.length
    );
  });

  it("hands the dedupe step the red check's own reading of dedupe, and no step runs pnpm dedupe or the whole red check, when --static runs", () => {
    const repo = createRepository();

    runStatic(repo);

    const calls = lines(readFileSync(path.join(scratchRoot, "timeout-calls.txt"), "utf8"));
    expect(calls.filter((call) => call.includes("dedupe"))).toEqual([
      "--kill-after=30 3600 node scripts/testing/red-check.mjs --gate dedupe",
    ]);
    expect(calls.filter((call) => call.includes("check:red"))).toEqual([]);
  });

  it("prints STATIC RED naming the failing step and exits 1 when one static step fails", () => {
    const repo = createRepository();

    const result = runStatic(repo, { STUB_FAIL_ON: "pnpm check:duplicates" });

    expect(result.status).toBe(1);
    expect(lastLine(result.stdout)).toBe(
      `STATIC RED: 1 of ${STATIC_STEPS.length} static steps failed: duplicates; a static run certifies nothing`
    );
  });

  it("prints STATIC RED naming the log and exits 1 when every step exits 0 but lint.log holds a warning line", () => {
    const repo = createRepository();

    const result = runStatic(repo, {
      STUB_PRINT_ON: LINT_COMMAND,
      STUB_PRINT: "src/a.ts: 1 warning",
    });

    expect(result.status).toBe(1);
    expect(lines(result.stdout)).toContain("  lint.log:1:src/a.ts: 1 warning");
    expect(lastLine(result.stdout)).toBe(
      "STATIC RED: 1 warning line(s) in lint.log; a static run certifies nothing"
    );
  });

  it("prints STATIC GREEN when a static log holds only a path and a flag the verdict does not count as warnings", () => {
    const repo = createRepository();

    const result = runStatic(repo, {
      STUB_PRINT_ON: LINT_COMMAND,
      STUB_PRINT: "src/warnings/index.ts\neslint --max-warnings 0",
    });

    expect(result.status).toBe(0);
    expect(lastLine(result.stdout)).toBe(
      `STATIC GREEN: all ${STATIC_STEPS.length} static steps exited 0 and no log holds a warning line; a static run certifies nothing`
    );
  });

  it("records only the static steps in its own log directory and writes no verdict when --static runs", () => {
    const repo = createRepository();
    const sha = git(repo, ["rev-parse", "HEAD"]);

    runStatic(repo);

    const stateDir = path.join(repo, ".claude", "state");
    const stepsFile = path.join(stateDir, "battery-static-logs", sha, "steps.tsv");
    const recorded = lines(readFileSync(stepsFile, "utf8")).map((row) => row.split("\t")[0]);
    expect(readdirSync(stateDir)).toEqual(["battery-static-logs"]);
    expect(recorded).toEqual([...STATIC_STEPS]);
  });

  it("records each step's exit code and the seconds it took when --static runs", () => {
    const repo = createRepository();
    const sha = git(repo, ["rev-parse", "HEAD"]);

    runStatic(repo, { STUB_SLOW_ON: LINT_COMMAND });

    const rows = lines(
      readFileSync(
        path.join(repo, ".claude", "state", "battery-static-logs", sha, "steps.tsv"),
        "utf8"
      )
    );
    const seconds = Number(rows.find((row) => row.startsWith("lint\t"))?.split("\t")[2]);
    expect(rows.filter((row) => !/^[a-z0-9-]+\t0\t\d+$/.test(row))).toEqual([]);
    expect(seconds).toBeGreaterThanOrEqual(1);
  });

  it("repeats the last line of the fitness step's log, which names the numbered steps that did not pass", () => {
    const repo = createRepository();
    const summary = "fitness-steps: RED: 1 of 60 numbered steps did not pass: #5 (exit 1)";

    const result = runStatic(repo, {
      STUB_PRINT_ON: "fitness-steps.mjs",
      STUB_PRINT: `fitness-steps: #5 FAILED, 0s: exit 1\n${summary}`,
    });

    expect(lines(result.stdout)).toContain(summary);
    expect(lines(result.stdout)).not.toContain("fitness-steps: #5 FAILED, 0s: exit 1");
  });

  it("leaves a full run's log directory untouched when --static runs with BATTERY_OUT naming it", () => {
    const repo = createRepository();
    const fullRunLogs = path.join(scratchRoot, "full-run-logs");
    mkdirSync(fullRunLogs);
    writeFileSync(path.join(fullRunLogs, "steps.tsv"), "install\t0\n");
    writeFileSync(path.join(fullRunLogs, "install.log"), "full run\n");

    runStatic(repo, { BATTERY_OUT: fullRunLogs });

    expect(readdirSync(fullRunLogs).sort()).toEqual(["install.log", "steps.tsv"]);
    expect(readFileSync(path.join(fullRunLogs, "steps.tsv"), "utf8")).toBe("install\t0\n");
    expect(readFileSync(path.join(fullRunLogs, "install.log"), "utf8")).toBe("full run\n");
  });

  it("prints the dirty-tree notice and still runs when --static runs on a dirty tree", () => {
    const repo = createRepository();
    makeDirty(repo);

    const result = runStatic(repo);

    expect(result.status).toBe(0);
    expect(result.stderr).toContain(
      "battery: static run on a tree with 1 changed path(s); of the fitness steps, #47 checks only the files changed in commits, and #52 and #53 list files with git ls-files, so neither sees an untracked file"
    );
    expect(lastLine(result.stdout)).toMatch(/^STATIC GREEN: /);
  });

  it("prints STATIC RED and exits 1 when the static-result module prints nothing and exits 0", () => {
    const repo = createRepository();
    writeFileSync(
      path.join(repo, "scripts", "testing", "battery-static.mjs"),
      "// prints nothing\n"
    );

    const result = runStatic(repo);

    expect(result.status).toBe(1);
    expect(lastLine(result.stdout)).toBe(
      "STATIC RED: battery-static.mjs exited 0 without a last line that matches its exit code, so no static result stands; a static run certifies nothing"
    );
  });

  it("prints STATIC RED and exits 1 when the static-result module does not parse", () => {
    const repo = createRepository();
    writeFileSync(
      path.join(repo, "scripts", "testing", "battery-static.mjs"),
      "export const = ;\n"
    );

    const result = runStatic(repo);

    expect(result.status).toBe(1);
    expect(lastLine(result.stdout)).toBe(
      "STATIC RED: battery-static.mjs exited 1 without a last line that matches its exit code, so no static result stands; a static run certifies nothing"
    );
  });
});

describe("battery.sh story steps", () => {
  it("starts each portal's story run with that portal's Storybook dependency cache deleted when a stale one is on disk", () => {
    const repo = createRepository();
    plantStaleCaches(repo);

    runFull(repo);

    const calls = lines(readFileSync(path.join(scratchRoot, "pnpm-calls.txt"), "utf8"));
    expect(calls.filter((call) => call.includes(" test:stories;"))).toEqual([
      "--filter @apps/client test:stories; apps/client cache gone; apps/admin cache kept",
      "--filter @apps/admin test:stories; apps/client cache gone; apps/admin cache gone",
    ]);
  });

  it("records exit 1 for the stories step and exit 0 for stories-admin when a story of the client fails its run", () => {
    const repo = createRepository();
    plantStaleCaches(repo);

    runFull(repo, { STUB_PNPM_FAIL_ON: "@apps/client test:stories" });

    expect(storyStepRows()).toEqual(["stories\t1", "stories-admin\t0"]);
  });

  it("records exit 1 for the stories step, with the refusal in its log, and starts no client story run when the deletion of the client's stale cache fails", () => {
    const repo = createRepository();
    plantStaleCaches(repo);
    const clientCache = "apps/client/node_modules/.cache/storybook";
    mkdirSync(path.join(scratchRoot, "bin"), { recursive: true });
    writeFileSync(path.join(scratchRoot, "bin", "rm"), STUB_RM, { mode: 0o755 });

    runFull(repo, {
      STUB_RM_CALLS: path.join(scratchRoot, "rm-calls.txt"),
      STUB_RM_FAIL_ON: clientCache,
      STUB_REAL_RM: execFileSync("sh", ["-c", "command -v rm"], { encoding: "utf8" }).trim(),
    });

    const calls = lines(readFileSync(path.join(scratchRoot, "pnpm-calls.txt"), "utf8"));
    const removals = lines(readFileSync(path.join(scratchRoot, "rm-calls.txt"), "utf8"));
    expect(storyStepRows()).toEqual(["stories\t1", "stories-admin\t0"]);
    expect(calls.filter((call) => call.includes(" test:stories;"))).toEqual([
      "--filter @apps/admin test:stories; apps/client cache kept; apps/admin cache gone",
    ]);
    expect(removals.filter((call) => call.includes(".cache/storybook"))).toEqual([
      `-rf -- ${clientCache}`,
      "-rf -- apps/admin/node_modules/.cache/storybook",
    ]);
    expect(lines(readFileSync(path.join(scratchRoot, "full-logs", "stories.log"), "utf8"))).toEqual(
      [`rm: cannot remove '${clientCache}': Permission denied`]
    );
  });

  it("records exit 1 with the probe's remedy and runs no admin story when the admin portal's Chromium probe fails", () => {
    const repo = createRepository();
    plantStaleCaches(repo);

    runFull(repo, { STUB_PNPM_FAIL_ON: "@apps/admin exec node" });

    const calls = lines(readFileSync(path.join(scratchRoot, "pnpm-calls.txt"), "utf8"));
    expect(storyStepRows()).toEqual(["stories\t0", "stories-admin\t1"]);
    expect(calls.filter((call) => call.startsWith("--filter @apps/admin test:stories"))).toEqual(
      []
    );
    expect(
      lines(readFileSync(path.join(scratchRoot, "full-logs", "stories-admin.log"), "utf8"))
    ).toContain(
      "stories-admin: the Playwright Chromium probe failed (see the error above); if the browser is missing, run: pnpm --filter @apps/admin exec playwright install chromium"
    );
  });
});
