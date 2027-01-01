/**
 * @file batteryRepeat.test.ts
 * @description Pins `scripts/testing/battery-repeat.mjs`, the battery's step `repeat`: every test of
 *   every Vitest file the branch adds or modifies runs ten times in total, or fewer when one run of
 *   the file is slow, under the config that collects the file, and one failure is RED.
 *
 *   The command runs as a process in a scratch workspace whose package holds a real Vitest config
 *   and real test files, so the count is Vitest's own. The reach engine is a stand-in, a script that
 *   prints the planted map of files to collectors, because the real one lists this repository. One
 *   case also stands in for Vitest, to report files that take minutes. A planted test counts its
 *   runs in a file of the scratch directory.
 * @layer infrastructure
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const COMMAND = path.join(REPO_ROOT, "scripts", "testing", "battery-repeat.mjs");
/** Each case starts pnpm twice and Vitest once or twice. */
const PROCESS_TIMEOUT_MS = 60_000;

/** The module's surface as the suite uses it, loaded by a computed path as its neighbours are. */
interface BatteryRepeatModule {
  readonly runsFor: (seconds: number) => number;
}

const PKG_CONFIG = "vitest:pkg/vitest.config.mjs";
const GATES_CONFIG = "vitest:pkg/vitest.scripts.config.mjs";

let scratch = "";
let repo = "";
let base = "";
/** What the planted reach engine answers: each collected file and the sources that collect it. */
let reach: Record<string, readonly string[]> = {};

const childEnv = (): Record<string, string> => {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    // The parent run's own variables would make the child's Vitest take itself for a worker.
    if (value === undefined || /^(GIT_|VITEST|GITHUB_)/.test(key)) continue;
    env[key] = value;
  }
  return env;
};

const git = (...args: readonly string[]): string =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=r",
      "-c",
      "user.email=r@example.invalid",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd: repo, env: childEnv(), encoding: "utf8" }
  ).trim();

const commitAll = (message: string): string => {
  git("add", "--all");
  git("commit", "--quiet", "--no-verify", "--allow-empty", "-m", message);
  return git("rev-parse", "HEAD");
};

const put = (file: string, text: string): void => {
  const target = path.join(repo, file);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text);
};

/** A test that adds one character to its counter file on every run, then runs `check`. */
const counting = (counter: string, check = "expect(runs).toBeGreaterThan(0)"): string =>
  [
    'import { appendFileSync, readFileSync } from "node:fs";',
    'import { expect, it } from "vitest";',
    `const counter = ${JSON.stringify(path.join(scratch, counter))};`,
    'it("counts its runs", () => {',
    '  appendFileSync(counter, "x");',
    '  const runs = readFileSync(counter, "utf8").length;',
    `  ${check};`,
    "});",
    "",
  ].join("\n");

const runsOf = (counter: string): number => {
  const file = path.join(scratch, counter);
  return existsSync(file) ? readFileSync(file, "utf8").length : 0;
};

const configOf = (include: string, exclude: readonly string[] = []): string =>
  `export default { test: { include: [${JSON.stringify(include)}], exclude: ${JSON.stringify(exclude)} } };\n`;

const run = (
  args: readonly string[] = []
): { readonly status: number; readonly output: string; readonly own: string[] } => {
  writeFileSync(
    path.join(scratch, "reach.json"),
    JSON.stringify({ violations: [], errors: [], reach })
  );
  const result = spawnSync(process.execPath, [COMMAND, ...args], {
    cwd: repo,
    env: childEnv(),
    encoding: "utf8",
  });
  const output = `${result.stdout}${result.stderr}`;
  return {
    status: result.status ?? -1,
    output,
    own: output
      .split("\n")
      .filter((line) => line.startsWith("battery-repeat: "))
      .map((line) => line.replace(/ took \d+\.\d s /, " took <n> s ")),
  };
};

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "battery-repeat-"));
  repo = path.join(scratch, "repo");
  mkdirSync(repo);
  git("init", "--quiet");
  put(".gitignore", "node_modules\n");
  put("pnpm-workspace.yaml", 'packages:\n  - "pkg"\n  - "packages/*"\n');
  put("package.json", '{ "name": "scratch", "private": true }\n');
  put("pkg/package.json", '{ "name": "pkg", "private": true, "type": "module" }\n');
  put("pkg/vitest.config.mjs", configOf("tests/*.test.ts"));
  put("pkg/tests/old.test.ts", counting("old"));
  put(
    "packages/test-contracts/package.json",
    JSON.stringify({
      name: "@packages/test-contracts",
      private: true,
      scripts: { reach: "node reach.mjs" },
    })
  );
  put(
    "packages/test-contracts/reach.mjs",
    `import { readFileSync } from "node:fs";\nprocess.stdout.write(readFileSync(${JSON.stringify(
      path.join(scratch, "reach.json")
    )}, "utf8"));\n`
  );
  symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(repo, "pkg", "node_modules"));
  base = commitAll("base");
  git("update-ref", "refs/remotes/origin/main", base);
  reach = { "pkg/tests/old.test.ts": [PKG_CONFIG] };
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("battery-repeat", { timeout: PROCESS_TIMEOUT_MS }, () => {
  it("exits 0 having run an added file's test ten times, and no file the branch left alone", () => {
    put("pkg/tests/new.test.ts", counting("new"));
    commitAll("branch");
    reach["pkg/tests/new.test.ts"] = [PKG_CONFIG];

    const result = run();

    expect(result.own).toEqual([
      `battery-repeat: 1 Vitest test file(s) added or modified, or naming a changed helper or fixture, against ${base}`,
      'battery-repeat: pkg/vitest.config.mjs: "pkg/tests/new.test.ts" took <n> s in one run: 10 runs of its tests, 2 samples of its file-level hooks',
      "battery-repeat: GREEN: every test of 1 file(s) passed in every run",
    ]);
    expect(result.status).toBe(0);
    expect(runsOf("new")).toBe(10);
    expect(runsOf("old")).toBe(0);
  });

  it("exits 1 naming the config when a modified file's test fails on its seventh run alone", () => {
    put("pkg/tests/old.test.ts", counting("old", "expect(runs).not.toBe(7)"));
    commitAll("branch");

    const result = run();

    expect(result.status).toBe(1);
    expect(result.own.at(-1)).toBe(
      "battery-repeat: RED: pkg/vitest.config.mjs: a test failed in one of runs 2 to 10 (exit 1)"
    );
  });

  it("runs an untracked file, and each file under the config that collects it, going on after a failure", () => {
    put("pkg/vitest.scripts.config.mjs", configOf("gates/*.test.ts"));
    put("pkg/tests/new.test.ts", counting("new", "expect(runs).not.toBe(2)"));
    put("pkg/gates/gate.test.ts", counting("gate"));
    reach["pkg/tests/new.test.ts"] = [PKG_CONFIG];
    reach["pkg/gates/gate.test.ts"] = [GATES_CONFIG];

    const result = run();

    expect(result.status).toBe(1);
    expect(runsOf("gate")).toBe(10);
    expect(result.own).toContain(
      'battery-repeat: pkg/vitest.scripts.config.mjs: "pkg/gates/gate.test.ts" took <n> s in one run: 10 runs of its tests, 2 samples of its file-level hooks'
    );
    expect(result.own.at(-1)).toContain("RED: pkg/vitest.config.mjs: ");
  });

  it("exits 1 after the first run, and repeats nothing, when a test fails in it", () => {
    put("pkg/tests/new.test.ts", counting("new", "expect(runs).toBe(0)"));
    commitAll("branch");
    reach["pkg/tests/new.test.ts"] = [PKG_CONFIG];

    const result = run();

    expect(result.status).toBe(1);
    expect(result.own.at(-1)).toBe(
      "battery-repeat: RED: pkg/vitest.config.mjs: a test failed in the first run (exit 1)"
    );
    expect(runsOf("new")).toBe(1);
  });

  it("repeats a slow file fewer times, by what its first run took, and prints the count", () => {
    const seconds = { "quick.test.ts": 60, "slow.test.ts": 180, "slowest.test.ts": 291 };
    for (const name of Object.keys(seconds)) {
      put(`pkg/tests/${name}`, counting(name));
      reach[`pkg/tests/${name}`] = [PKG_CONFIG];
    }
    commitAll("branch");
    rmSync(path.join(repo, "pkg", "node_modules"));
    mkdirSync(path.join(repo, "pkg", "node_modules", ".bin"), { recursive: true });
    const calls = path.join(scratch, "vitest-calls.txt");
    writeFileSync(
      path.join(repo, "pkg", "node_modules", ".bin", "vitest"),
      `#!/usr/bin/env node
const { appendFileSync, writeFileSync } = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const files = args.filter((arg) => arg.endsWith(".test.ts"));
const repeats = args.find((arg) => arg.startsWith("--repeats=")) ?? "once";
appendFileSync(${JSON.stringify(calls)}, repeats + " " + files.map((f) => path.basename(f)).join(" ") + "\\n");
const seconds = ${JSON.stringify(seconds)};
const report = args.find((arg) => arg.startsWith("--outputFile.json=")).split("=")[1];
writeFileSync(report, JSON.stringify({ testResults: files.map((name) => ({
  name, startTime: 1000, endTime: 1000 + seconds[path.basename(name)] * 1000,
  assertionResults: [{ status: "passed" }],
})) }));
`,
      { mode: 0o755 }
    );

    const result = run();

    expect(readFileSync(calls, "utf8").trimEnd().split("\n")).toEqual([
      "once quick.test.ts slow.test.ts slowest.test.ts",
      "--repeats=8 quick.test.ts",
      "--repeats=3 slow.test.ts",
      "--repeats=1 slowest.test.ts",
    ]);
    expect(result.own.slice(1, 4).map((line) => line.split(": ").at(-1))).toEqual([
      "10 runs of its tests, 2 samples of its file-level hooks",
      "5 runs of its tests, 2 samples of its file-level hooks; fewer because one run is slow",
      "3 runs of its tests, 2 samples of its file-level hooks; fewer because one run is slow",
    ]);
    expect(result.status).toBe(0);
  });

  it.each([
    [0, 10],
    [60, 10],
    [60.1, 5],
    [180, 5],
    [180.1, 3],
    [3600, 3],
  ])("gives a file that takes %d seconds %d runs", async (seconds, runs) => {
    const { runsFor } = (await import(COMMAND)) as BatteryRepeatModule;

    expect(runsFor(seconds)).toBe(runs);
  });

  it("exits 0 saying so when the branch adds and modifies no Vitest test file", () => {
    git("rm", "--quiet", "pkg/tests/old.test.ts");
    put("pkg/src.ts", "export {};\n");
    commitAll("branch");
    reach = {};

    const result = run();

    expect(result.own).toEqual([
      `battery-repeat: 0 Vitest test file(s) added or modified, or naming a changed helper or fixture, against ${base}`,
      "battery-repeat: GREEN: nothing to repeat",
    ]);
    expect(result.status).toBe(0);
  });

  it("names each test file another runner owns and runs none of them", () => {
    put("pkg/tests/db.integration.test.ts", "throw new Error('never loaded');\n");
    commitAll("branch");
    reach["pkg/tests/db.integration.test.ts"] = ["node:pkg/run-tests.sh#services"];

    const result = run();

    expect(result.own[1]).toBe(
      'battery-repeat: not repeated, node:pkg/run-tests.sh#services runs it: "pkg/tests/db.integration.test.ts"'
    );
    expect(result.status).toBe(0);
  });

  it("exits 1 naming a changed test file that no collector runs", () => {
    put("elsewhere/lost.test.ts", counting("lost"));
    commitAll("branch");

    const result = run();

    expect(result.status).toBe(1);
    expect(result.own.at(-1)).toBe(
      'battery-repeat: RED: no collector runs "elsewhere/lost.test.ts", so it was not repeated'
    );
  });

  it("exits 1 naming a file Vitest was given and did not run", () => {
    put("pkg/vitest.config.mjs", configOf("tests/*.test.ts", ["tests/new.test.ts"]));
    put("pkg/tests/new.test.ts", counting("new"));
    put("pkg/tests/old.test.ts", `${counting("old")}// changed\n`);
    commitAll("branch");
    reach["pkg/tests/new.test.ts"] = [PKG_CONFIG];

    const result = run();

    expect(result.status).toBe(1);
    expect(result.own.at(-1)).toBe(
      'battery-repeat: RED: pkg/vitest.config.mjs: no test of "pkg/tests/new.test.ts" ran'
    );
  });

  it("runs a file whose name a shell would read as code, and prints it on one line", () => {
    const name = "pkg/tests/-x 'q' \"d\" $(touch forged)\napi\t0\t1.test.ts";
    put(name, counting("odd"));
    commitAll("branch");
    reach[name] = [PKG_CONFIG];

    const result = run();

    expect(result.own).toContain(
      `battery-repeat: pkg/vitest.config.mjs: ${JSON.stringify(name)} took <n> s in one run: 10 runs of its tests, 2 samples of its file-level hooks`
    );
    expect(result.status).toBe(0);
    expect(runsOf("odd")).toBe(10);
    expect(existsSync(path.join(repo, "pkg", "forged"))).toBe(false);
  });

  it("runs three times a test file that did not change and names a changed helper or fixture, and no other", () => {
    put("pkg/tests/helpers/clock.ts", "export const now = 1;\n");
    put("pkg/tests/fixtures/row.json", "{}\n");
    put(
      "pkg/tests/uses.test.ts",
      `import { now } from "./helpers/clock.js";\n${counting("uses")}export const held = now;\n`
    );
    put(
      "pkg/tests/reads.test.ts",
      `${counting("reads")}export const row = new URL("./fixtures/row.json", import.meta.url);\n`
    );
    for (const name of ["uses", "reads"]) reach[`pkg/tests/${name}.test.ts`] = [PKG_CONFIG];
    git("update-ref", "refs/remotes/origin/main", commitAll("main"));
    put("pkg/tests/helpers/clock.ts", "export const now = 2;\n");
    put("pkg/tests/fixtures/row.json", "[]\n");
    commitAll("branch");

    const result = run();

    expect(result.status).toBe(0);
    expect([runsOf("uses"), runsOf("reads"), runsOf("old")]).toEqual([3, 3, 0]);
    expect(result.own).toContain(
      'battery-repeat: pkg/vitest.config.mjs: "pkg/tests/uses.test.ts" took <n> s in one run: 3 runs of its tests, ' +
        '2 samples of its file-level hooks; fewer because it did not change, and names "pkg/tests/helpers/clock.ts", which did'
    );
  });

  it("takes for a helper a file named as one outside the tests' folders, and not the source beside it", () => {
    put("pkg/src/clock.test-helpers.ts", "export const now = 1;\n");
    put("pkg/src/clock.ts", "export const now = 1;\n");
    put(
      "pkg/tests/helped.test.ts",
      `import { now } from "../src/clock.test-helpers.js";\n${counting("helped")}export const held = now;\n`
    );
    put(
      "pkg/tests/plain.test.ts",
      `import { now } from "../src/clock.js";\n${counting("plain")}export const held = now;\n`
    );
    for (const name of ["helped", "plain"]) reach[`pkg/tests/${name}.test.ts`] = [PKG_CONFIG];
    git("update-ref", "refs/remotes/origin/main", commitAll("main"));
    put("pkg/src/clock.test-helpers.ts", "export const now = 2;\n");
    put("pkg/src/clock.ts", "export const now = 2;\n");
    commitAll("branch");

    const result = run();

    expect(result.status).toBe(0);
    expect([runsOf("helped"), runsOf("plain")]).toEqual([3, 0]);
  });

  it("gives a file that changed its own count though it also names a changed helper", () => {
    put("pkg/tests/helpers/clock.ts", "export const now = 1;\n");
    put(
      "pkg/tests/new.test.ts",
      `import { now } from "./helpers/clock.js";\n${counting("new")}export const held = now;\n`
    );
    commitAll("branch");
    reach["pkg/tests/new.test.ts"] = [PKG_CONFIG];

    const result = run();

    expect(result.status).toBe(0);
    expect(runsOf("new")).toBe(10);
  });

  it("names a changed setup file that no test file names", () => {
    put("pkg/tests/setup.ts", "export {};\n");
    commitAll("branch");

    const result = run();

    expect(result.own[1]).toBe(
      'battery-repeat: "pkg/tests/setup.ts" changed, and no other test file is repeated for it alone'
    );
    expect(result.status).toBe(0);
  });

  it("samples a file's own hooks twice, whatever the count of its tests", () => {
    put(
      "pkg/tests/new.test.ts",
      `${counting("new")}import { beforeAll } from "vitest";\nbeforeAll(() => appendFileSync(${JSON.stringify(
        path.join(scratch, "hooks")
      )}, "x"));\n`
    );
    commitAll("branch");
    reach["pkg/tests/new.test.ts"] = [PKG_CONFIG];

    run();

    expect([runsOf("new"), runsOf("hooks")]).toEqual([10, 2]);
  });

  it("compares with the commit --base names, and exits 2 on any other argument", () => {
    put("pkg/tests/new.test.ts", counting("new"));
    const branch = commitAll("branch");

    const compared = run(["--base", branch]);

    expect(compared.own[0]).toContain(`against ${branch}`);
    expect(compared.status).toBe(0);
    expect(run(["--only"]).status).toBe(2);
  });

  it("exits 1 when HEAD and origin/main share no commit", () => {
    git("update-ref", "-d", "refs/remotes/origin/main");

    const result = run();

    expect(result.status).toBe(1);
    expect(result.own[0]).toContain("battery-repeat: RED: ");
  });
});
