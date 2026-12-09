/**
 * @file singleVersionGate.test.ts
 * @description Pins the single-version gate, `syncpack lint` over every workspace manifest, in the
 *   two places that run it: the `syncpack` step of `scripts/testing/battery.sh` and the
 *   single-version step of the job `dependency-consistency` of `.github/workflows/fitness.yml`.
 *   Both hand `pnpm exec` the workspace's own syncpack with the gate's flags and name no version,
 *   so the copy that runs is the one the lockfile records with its integrity hash and no step
 *   fetches one; the workflow's step runs after the job's install, whose lockfile is frozen by
 *   default. No other line of the battery or of a workflow names syncpack as a program, so a second
 *   step that names it fails the suite too; a step that reaches the tool through another script, or
 *   that splits the word across lines, is not seen here. The files are read as text, and each
 *   reader throws when it does not find exactly one step of the form it reads, so a renamed or
 *   reshaped step fails the suite instead of passing unread.
 *
 *   The second half runs the declared syncpack from the workspace's install, with the
 *   repository's `.syncpackrc.json` and the gate's flags, on a scratch workspace of three
 *   manifests and a catalog: it passes when they agree, and refuses each kind of finding the gate
 *   exists for. The child's environment is empty and its working directory is the scratch
 *   workspace, so it reads no manifest of the repository. The configuration's `$schema` names the
 *   schema the installed package ships, so the file is checked against the version that runs.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import {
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
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const BATTERY_SCRIPT = path.join(REPO_ROOT, "scripts", "testing", "battery.sh");
const WORKFLOW = path.join(REPO_ROOT, ".github", "workflows", "fitness.yml");
const SETUP_ACTION = path.join(
  REPO_ROOT,
  ".github",
  "actions",
  "setup-node-pnpm-cache",
  "action.yml"
);
const SYNCPACK_CONFIG = path.join(REPO_ROOT, ".syncpackrc.json");
/** The launcher of the syncpack the root manifest declares, where the workspace's install put it. */
const SYNCPACK_ENTRY = path.join(REPO_ROOT, "node_modules", "syncpack", "index.cjs");

/** The gate's subcommand and flags: the dependency types it reads, npm's overrides among them. */
const GATE_ARGUMENTS = ["lint", "--dependency-types", "prod,dev,peer,overrides"] as const;
/** The longest one run of the declared syncpack may take on the scratch workspace before it is cut. */
const SYNCPACK_TIMEOUT_MS = 30_000;
/** What both places run: the workspace's syncpack through `pnpm exec`, with no version. */
const PLANNED_COMMAND = ["pnpm", "exec", "syncpack", ...GATE_ARGUMENTS].join(" ");

const BATTERY_STEP = "syncpack";
const JOB = "dependency-consistency";
/** The opening line of the workflow's single-version step, up to its tool's name. */
const GATE_STEP_OPENING = '      - name: "Single-version gate: syncpack';
const RUN_KEY = "        run: ";
/** The key that makes a step the job's install: the setup action, which installs the workspace. */
const INSTALL_KEY = "        uses: ./.github/actions/setup-node-pnpm-cache";
const WITH_KEY = "        with:";

/** The schema the installed syncpack ships, which the configuration names as its `$schema`. */
const INSTALLED_SCHEMA = "./node_modules/syncpack/schema.json";
/** The directory of every workflow, each of whose files is read for a line that runs syncpack. */
const WORKFLOWS_DIR = path.join(".github", "workflows");
const BATTERY_FILE = path.join("scripts", "testing", "battery.sh");
/**
 * syncpack as a word: not inside another name, and not the configuration file's `.syncpackrc`, so a
 * path, a launcher's argument or a version suffix (`syncpack@15.3.3`) all count.
 */
const SYNCPACK_WORD = /(?:^|[^A-Za-z0-9_.])syncpack(?:[^A-Za-z0-9_]|$)/i;

/** One line of a tracked file, trimmed, with the file's path from the repository's root. */
interface FileLine {
  readonly file: string;
  readonly line: string;
}

/**
 * The lines of a file that name syncpack as a program: every line that holds the word, but a
 * comment and a step's `- name:`, which run nothing.
 */
const programLines = (file: string): FileLine[] =>
  readFileSync(path.join(REPO_ROOT, file), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#") && !line.startsWith("- name:"))
    .filter((line) => SYNCPACK_WORD.test(line))
    .map((line) => ({ file, line }));

/** Every file under the workflows directory, as a path from the repository's root, sorted. */
const workflowFiles = (): string[] =>
  readdirSync(path.join(REPO_ROOT, WORKFLOWS_DIR), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(REPO_ROOT, path.join(entry.parentPath, entry.name)))
    .sort();

/**
 * The command the battery's one declaration `step <kind> <name> <command…>` of `name` hands its
 * step; it throws when the script declares that name in no step or in more than one.
 */
const batteryStepCommand = (script: string, name: string): string => {
  const commands = script
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((words) => words[0] === "step" && words[2] === name)
    .map((words) => words.slice(3).join(" "));
  const [command] = commands;
  if (commands.length !== 1 || command === undefined) {
    throw new Error(`battery.sh declares ${String(commands.length)} steps named ${name}, not one`);
  }
  return command;
};

/**
 * The steps of `job` in a workflow read as text, each as its lines: an entry opens at a line that
 * starts `      - ` under the job's `steps:` and runs to the next one. It throws when the workflow
 * does not declare the job exactly once, or the job holds no `steps:`.
 */
const jobSteps = (workflow: string, job: string): string[][] => {
  const lines = workflow.split("\n");
  const opened = lines.flatMap((line, at) => (line === `  ${job}:` ? [at] : []));
  const [start] = opened;
  if (opened.length !== 1 || start === undefined) {
    throw new Error(
      `the workflow declares the job ${job} ${String(opened.length)} times, not once`
    );
  }
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^ {2}\S/.test(line));
  const body = end === -1 ? rest : rest.slice(0, end);
  const stepsAt = body.indexOf("    steps:");
  if (stepsAt === -1) throw new Error(`the job ${job} holds no steps`);
  const steps: string[][] = [];
  for (const line of body.slice(stepsAt + 1)) {
    if (line.startsWith("      - ")) steps.push([line]);
    else steps.at(-1)?.push(line);
  }
  return steps;
};

/** The position of the single-version step among the job's steps; it throws unless there is one. */
const gateStepAt = (steps: readonly (readonly string[])[]): number => {
  const found = steps.flatMap((step, at) =>
    step[0]?.startsWith(GATE_STEP_OPENING) === true ? [at] : []
  );
  const [at] = found;
  if (found.length !== 1 || at === undefined) {
    throw new Error(
      `the job ${JOB} holds ${String(found.length)} steps opening ${GATE_STEP_OPENING.trim()}, not one`
    );
  }
  return at;
};

/** The one-line `run:` of the single-version step; it throws on none, two, or a block. */
const singleVersionRun = (workflow: string): string => {
  const steps = jobSteps(workflow, JOB);
  const runs = (steps[gateStepAt(steps)] ?? [])
    .filter((line) => line.startsWith(RUN_KEY))
    .map((line) => line.slice(RUN_KEY.length));
  const [run] = runs;
  if (runs.length !== 1 || run === undefined || run.startsWith("|") || run.startsWith(">")) {
    throw new Error("the single-version step holds no one-line run");
  }
  return run;
};

/**
 * The keys the single-version step declares at its own depth, in the order written: the key of its
 * opening line and each sibling of it. A line nested under one of them, a comment and a blank line
 * are not read. It throws on any other line at that depth that is not a plain `key:`, so a key
 * written quoted, or with a space before its colon, cannot pass unread.
 */
const singleVersionStepKeys = (workflow: string): string[] => {
  const steps = jobSteps(workflow, JOB);
  return (steps[gateStepAt(steps)] ?? []).flatMap((line) => {
    const atStepDepth = /^ {6}(?:- | {2})(\S.*)$/.exec(line)?.[1];
    if (atStepDepth === undefined || atStepDepth.startsWith("#")) return [];
    const key = /^([A-Za-z-]+):(?: |$)/.exec(atStepDepth)?.[1];
    if (key === undefined) {
      throw new Error(
        `the single-version step holds a line at its own depth that is no plain key: ${line.trim()}`
      );
    }
    return [key];
  });
};

/** A workflow of the job and its single-version step alone, with `lines` between its name and its run. */
const workflowWithStepLines = (lines: readonly string[]): string =>
  [
    "jobs:",
    `  ${JOB}:`,
    "    runs-on: ubuntu-latest",
    "    steps:",
    `${GATE_STEP_OPENING} (a fixture)"`,
    ...lines,
    `${RUN_KEY}${PLANNED_COMMAND}`,
  ].join("\n");

/** The `default:` of one input of a composite action read as text; it throws unless there is one. */
const inputDefault = (action: string, input: string): string => {
  const lines = action.split("\n");
  const at = lines.indexOf(`  ${input}:`);
  const after = at === -1 ? [] : lines.slice(at + 1);
  const end = after.findIndex((line) => !line.startsWith("    "));
  const defaults = (end === -1 ? after : after.slice(0, end))
    .filter((line) => line.startsWith("    default: "))
    .map((line) => line.slice("    default: ".length));
  const [value] = defaults;
  if (defaults.length !== 1 || value === undefined) {
    throw new Error(`the action's input ${input} has ${String(defaults.length)} defaults, not one`);
  }
  return value;
};

/** One manifest of the scratch workspace. */
interface Manifest {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

/** The scratch workspace: the root manifest and the two packages under `packages/`. */
interface FixtureWorkspace {
  readonly root: Manifest;
  readonly alpha: Manifest;
  readonly beta: Manifest;
}

/** The syncpack run's exit code, and the lines of its report, trimmed, on both streams. */
interface SyncpackRun {
  readonly status: number | null;
  readonly report: readonly string[];
}

/** The workspace file of the scratch workspace: its packages, and a catalog of one entry. */
const WORKSPACE_FILE = 'packages:\n  - "packages/*"\ncatalog:\n  typescript: 6.0.3\n';

/** A workspace that agrees with itself: one version per dependency, exact, the catalog's by `catalog:`. */
const makeWorkspace = (overrides: Partial<FixtureWorkspace> = {}): FixtureWorkspace => ({
  root: { name: "fixture-root", devDependencies: { knip: "6.50.0" } },
  alpha: { name: "alpha", dependencies: { "left-pad": "1.3.0", typescript: "catalog:" } },
  beta: { name: "beta", dependencies: { "left-pad": "1.3.0", typescript: "catalog:" } },
  ...overrides,
});

let scratch = "";

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "single-version-gate-test-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const writeManifest = (directory: string, manifest: Manifest): void => {
  mkdirSync(path.join(scratch, directory), { recursive: true });
  writeFileSync(
    path.join(scratch, directory, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
};

/** Runs the declared syncpack once, with the gate's arguments, on the scratch workspace. */
const runDeclaredSyncpack = (workspace: FixtureWorkspace): SyncpackRun => {
  copyFileSync(SYNCPACK_CONFIG, path.join(scratch, ".syncpackrc.json"));
  writeFileSync(path.join(scratch, "pnpm-workspace.yaml"), WORKSPACE_FILE);
  writeManifest(".", workspace.root);
  writeManifest(path.join("packages", "alpha"), workspace.alpha);
  writeManifest(path.join("packages", "beta"), workspace.beta);
  const result = spawnSync(process.execPath, [SYNCPACK_ENTRY, ...GATE_ARGUMENTS], {
    cwd: scratch,
    encoding: "utf8",
    env: {},
    timeout: SYNCPACK_TIMEOUT_MS,
  });
  if (result.error !== undefined) {
    throw new Error(`the declared syncpack did not run to its end: ${result.error.message}`, {
      cause: result.error,
    });
  }
  const report = `${result.stdout}${result.stderr}`
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return { status: result.status, report };
};

/** The lines of a report that name one finding each. */
const findingsOf = (run: SyncpackRun): string[] =>
  run.report.filter((line) => line.startsWith("✘"));

describe("the single-version gate's two steps", () => {
  it("runs the workspace's syncpack through pnpm exec with the gate's flags and no version, in the static battery and in the workflow", () => {
    const battery = readFileSync(BATTERY_SCRIPT, "utf8");
    const workflow = readFileSync(WORKFLOW, "utf8");

    const commands = {
      battery: batteryStepCommand(battery, BATTERY_STEP),
      workflow: singleVersionRun(workflow),
    };

    expect(commands).toEqual({ battery: PLANNED_COMMAND, workflow: PLANNED_COMMAND });
  });

  it("runs syncpack on no line of the battery or of any workflow but the two steps, each with the planned command", () => {
    const lines = [BATTERY_FILE, ...workflowFiles()].flatMap(programLines);

    expect(lines).toEqual([
      { file: BATTERY_FILE, line: `step static ${BATTERY_STEP} ${PLANNED_COMMAND}` },
      { file: path.join(WORKFLOWS_DIR, "fitness.yml"), line: `run: ${PLANNED_COMMAND}` },
    ]);
  });

  it("names as the configuration's $schema the schema the installed syncpack ships, which is on disk", () => {
    const config = JSON.parse(readFileSync(SYNCPACK_CONFIG, "utf8")) as { $schema?: unknown };

    const schema = typeof config.$schema === "string" ? config.$schema : "";

    expect({
      schema,
      onDisk: schema !== "" && existsSync(path.resolve(REPO_ROOT, schema)),
    }).toEqual({ schema: INSTALLED_SCHEMA, onDisk: true });
  });

  it("declares on the workflow's single-version step its name and its run alone, so no key skips it or lets it fail", () => {
    const keys = singleVersionStepKeys(readFileSync(WORKFLOW, "utf8"));

    expect(keys).toEqual(["name", "run"]);
  });

  it.each([
    ["a quoted key", '        "continue-on-error": true'],
    ["a key with a space before its colon", "        if : false"],
  ])("refuses %s on the single-version step as a line it cannot read", (_spelling, line) => {
    const workflow = workflowWithStepLines([line]);

    expect(() => singleVersionStepKeys(workflow)).toThrow(
      `the single-version step holds a line at its own depth that is no plain key: ${line.trim()}`
    );
  });

  it("reads the step's own keys in order and neither a comment nor a line nested under a key", () => {
    const workflow = workflowWithStepLines([
      "        # a comment at the step's depth",
      "        env:",
      "          NAME: value",
      "        continue-on-error: true",
    ]);

    expect(singleVersionStepKeys(workflow)).toEqual(["name", "env", "continue-on-error", "run"]);
  });

  it("runs the workflow's single-version step after the job's one install, whose lockfile is frozen by default", () => {
    const steps = jobSteps(readFileSync(WORKFLOW, "utf8"), JOB);
    const action = readFileSync(SETUP_ACTION, "utf8");

    const installsBefore = steps
      .slice(0, gateStepAt(steps))
      .filter((step) => step.includes(INSTALL_KEY));

    expect({
      inputsOfEachInstall: installsBefore.map((step) =>
        step.filter((line) => line.startsWith(WITH_KEY))
      ),
      frozenLockfileByDefault: inputDefault(action, "frozen-lockfile"),
    }).toEqual({ inputsOfEachInstall: [[]], frozenLockfileByDefault: '"true"' });
  });

  it.each([
    [
      "the battery declares no syncpack step",
      (): string =>
        batteryStepCommand("step static lint pnpm lint --max-warnings 0\n", BATTERY_STEP),
      "battery.sh declares 0 steps named syncpack, not one",
    ],
    [
      "the battery declares two syncpack steps",
      (): string =>
        batteryStepCommand(`step static syncpack ${PLANNED_COMMAND}\n`.repeat(2), BATTERY_STEP),
      "battery.sh declares 2 steps named syncpack, not one",
    ],
    [
      "the job holds no single-version step",
      (): string =>
        singleVersionRun(
          `jobs:\n  ${JOB}:\n    steps:\n      - name: "Dedupe gate"\n        run: pnpm dedupe --check\n`
        ),
      `the job ${JOB} holds 0 steps opening - name: "Single-version gate: syncpack, not one`,
    ],
    [
      "the single-version step runs a block",
      (): string =>
        singleVersionRun(
          `jobs:\n  ${JOB}:\n    steps:\n${GATE_STEP_OPENING}"\n        run: |\n          ${PLANNED_COMMAND}\n`
        ),
      "the single-version step holds no one-line run",
    ],
    [
      "the workflow declares no such job",
      (): string => singleVersionRun("jobs:\n  other:\n    steps:\n"),
      `the workflow declares the job ${JOB} 0 times, not once`,
    ],
  ])("throws naming what it looked for when %s", (_case, read, message) => {
    expect(read).toThrow(message);
  });
});

describe("the declared syncpack with the repository's configuration", () => {
  it("exits 0 saying it found no issue when every manifest agrees with the others and with the catalog", () => {
    const run = runDeclaredSyncpack(makeWorkspace());

    expect(run).toEqual({ status: 0, report: ["✓ No issues found"] });
  });

  it.each([
    [
      "two versions of one dependency",
      {
        beta: { name: "beta", dependencies: { "left-pad": "1.2.0", typescript: "catalog:" } },
      },
      "✘ 1.2.0 → 1.3.0 in packages/beta/package.json at .dependencies (DiffersToHighestOrLowestSemver)",
    ],
    [
      "a range on a literal spec",
      { root: { name: "fixture-root", devDependencies: { knip: "^6.50.0" } } },
      "✘ ^6.50.0 → 6.50.0 in package.json at .devDependencies (SemverRangeMismatch)",
    ],
    [
      "a literal where the catalog holds the dependency",
      { beta: { name: "beta", dependencies: { "left-pad": "1.3.0", typescript: "6.0.3" } } },
      "✘ 6.0.3 → catalog: in packages/beta/package.json at .dependencies (DiffersToCatalog)",
    ],
  ])("exits 1 naming the one finding when a manifest holds %s", (_case, overrides, finding) => {
    const run = runDeclaredSyncpack(makeWorkspace(overrides));

    expect({ status: run.status, findings: findingsOf(run) }).toEqual({
      status: 1,
      findings: [finding],
    });
  });
});
