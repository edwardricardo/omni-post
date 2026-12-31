/**
 * @file nightlyWorkflow.test.ts
 * @description Pins what `.github/workflows/nightly.yml` owes the tests a change does not touch: the
 *   API's unit suite and the gate suites run three times each in random order, by the scripts of
 *   `apps/api/package.json`, with a seed the run prints under the title the alarm looks for; and the
 *   alarm, which opens the issue of a red night, waits for every other job and reads each one's
 *   result, so a job added later cannot fail with nobody told.
 * @layer infrastructure
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { describe, expect, it } from "vitest";
import {
  collectionOf,
  readMapping,
  readSequence,
  scalarOf,
  type Mapping,
} from "../../../../../scripts/testing/lib/workflow-yaml.mjs";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const TEXT = readFileSync(path.join(REPO_ROOT, ".github/workflows/nightly.yml"), "utf8");
const ALARM = "alarm";
const RANDOMIZED = "unit-randomized";

const jobs = readMapping(
  collectionOf(readMapping(TEXT.split("\n"), "nightly.yml"), "jobs"),
  "nightly.yml > jobs"
);

const jobOf = (id: string): Mapping => readMapping(jobs.get(id)?.body ?? [], id);

/** The values of a flow list written on one line, which the workflow reader leaves unread. */
const listOf = (mapping: Mapping, key: string): string[] =>
  (/^\[(.*)\]$/.exec(mapping.get(key)?.inline ?? "")?.[1] ?? "")
    .split(",")
    .map((value) => value.trim().replace(/^"(.*)"$/, "$1"))
    .filter((value) => value !== "");

const steps = (id: string): Mapping[] =>
  readSequence(collectionOf(jobOf(id), "steps"), `${id} > steps`).map((lines) =>
    readMapping(lines, `${id} > step`)
  );

describe("the nightly run in random order", () => {
  const matrix = (): Mapping =>
    readMapping(
      collectionOf(readMapping(collectionOf(jobOf(RANDOMIZED), "strategy"), "strategy"), "matrix"),
      "matrix"
    );

  it("runs the API's suite and the gate suites three times each", () => {
    const { scripts } = JSON.parse(
      readFileSync(path.join(REPO_ROOT, "apps/api/package.json"), "utf8")
    ) as { scripts: Readonly<Record<string, string>> };

    const suites = listOf(matrix(), "suite");

    expect(suites.map((suite) => scripts[suite])).toEqual([
      "vitest run",
      "vitest run --config vitest.scripts.config.ts",
    ]);
    expect(listOf(matrix(), "repeat")).toEqual(["1", "2", "3"]);
  });

  it("shuffles files and tests by the seed it printed, and hides no failure", () => {
    const running = steps(RANDOMIZED).filter((step) => scalarOf(step, "run")?.includes('$SUITE"'));
    const [step = new Map()] = running;

    expect(running).toHaveLength(1);
    expect(scalarOf(step, "run")).toBe(
      'pnpm --filter @apps/api run "$SUITE" --sequence.shuffle --sequence.seed="$SEED"'
    );
    expect([...step.keys()]).toEqual(["name", "env", "run"]);
    expect(scalarOf(readMapping(collectionOf(step, "env"), "env"), "SEED")).toBe(
      "${{ steps.seed.outputs.value }}"
    );
  });

  it("prints its seed under the title the alarm reads the replay command from", () => {
    const title = /const SEED_TITLE = "([^"]+)";/.exec(TEXT)?.[1] ?? "";

    const [seed = new Map()] = steps(RANDOMIZED).filter((step) => scalarOf(step, "id") === "seed");

    expect(title).not.toBe("");
    expect(scalarOf(seed, "run")).toContain(`::notice title=${title}::$replay`);
  });
});

describe("the nightly alarm", () => {
  it("waits for every other job, runs whatever they answered and reads each one's result", () => {
    const others = [...jobs.keys()].filter((id) => id !== ALARM);
    const alarm = jobOf(ALARM);

    expect(listOf(alarm, "needs").sort()).toEqual([...others].sort());
    expect(scalarOf(alarm, "if")).toBe("always()");
    for (const id of others) {
      const variable = new RegExp(`(\\w+): \\$\\{\\{ needs\\.${id}\\.result \\}\\}`).exec(
        TEXT
      )?.[1];
      expect(TEXT).toContain(`"${id}": process.env.${String(variable)},`);
    }
  });
});
