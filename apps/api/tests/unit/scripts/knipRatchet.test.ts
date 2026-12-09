/**
 * @file knipRatchet.test.ts
 * @description Pins `scripts/knip-ratchet.mjs`, the dead-code gate behind `pnpm check:dead-code`:
 *   it starts the workspace's own knip through `pnpm exec`, compares knip's JSON report with the
 *   `knip-baseline.json` of its working directory, fails on a finding the baseline does not hold,
 *   fails when the run prints no report to read, whatever its exit, and then leaves the baseline
 *   as it was, and with `--write` records the report as the baseline. The script does its work when it loads, so each case starts it as a process, node by
 *   its own path, in a scratch directory that holds the baseline. The child's environment is a
 *   `PATH` alone, and that `PATH` is one scratch directory holding a stand-in `pnpm` that records
 *   its arguments and prints the reply its case planned: knip never runs, and a launcher other
 *   than `pnpm` is found nowhere, so no case can reach the network or run a tool outside its
 *   scratch.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const GATE_SCRIPT = path.join(REPO_ROOT, "scripts", "knip-ratchet.mjs");
const BASELINE_FILE = "knip-baseline.json";

/** The arguments the gate hands `pnpm`: the workspace's knip, with the reporter the gate parses. */
const PLANNED_CALL = ["exec", "knip", "--reporter", "json"] as const;

/** One finding of knip's report: its category, the file and the symbol or package it names. */
interface Finding {
  readonly category: string;
  readonly file: string;
  readonly name: string;
}

/** What the stand-in `pnpm` prints on each stream, and its exit code. */
interface LauncherReply {
  readonly stdout: string;
  readonly stderr: string;
  readonly exit: number;
}

/** The gate's exit code and both of its streams. */
interface GateRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

const makeFinding = (overrides: Partial<Finding> = {}): Finding => ({
  category: "exports",
  file: "apps/api/src/unusedModule.ts",
  name: "unusedExport",
  ...overrides,
});

/** The gate's key for a finding: its category, file and name. */
const keyOf = ({ category, file, name }: Finding): string => `${category}::${file}::${name}`;

/** knip's JSON report: one entry per file, each finding under its category with its position. */
const makeReport = (findings: readonly Finding[]): string => {
  const byFile = new Map<string, Record<string, unknown[]>>();
  for (const { category, file, name } of findings) {
    const entry = byFile.get(file) ?? {};
    entry[category] = [...(entry[category] ?? []), { name, line: 1, col: 1, pos: 0 }];
    byFile.set(file, entry);
  }
  return JSON.stringify({ issues: [...byFile].map(([file, entry]) => ({ file, ...entry })) });
};

/** knip's answer by default: a report of one finding, and exit 1, as knip exits on findings. */
const makeReply = (overrides: Partial<LauncherReply> = {}): LauncherReply => ({
  stdout: makeReport([makeFinding()]),
  stderr: "",
  exit: 1,
  ...overrides,
});

/** What `pnpm exec` answers for a command that is not installed: nothing on stdout, and exit 1. */
const MISSING_KNIP: Partial<LauncherReply> = {
  stdout: "",
  stderr: 'Command "knip" not found\n',
  exit: 1,
};

/** A baseline as the gate writes it: the count and the sorted keys of its findings. */
const makeBaseline = (findings: readonly Finding[]): string =>
  `${JSON.stringify({ count: findings.length, keys: findings.map(keyOf).sort() }, null, 2)}\n`;

/**
 * Stands in for `pnpm`: it appends its arguments to the calls log, answers the planned call with
 * the planned reply, and refuses any other call by name with exit 64.
 */
const launcherStandIn = (reply: LauncherReply, callsLog: string): string =>
  [
    `#!${process.execPath}`,
    'const { appendFileSync } = require("node:fs");',
    "const args = process.argv.slice(2);",
    `appendFileSync(${JSON.stringify(callsLog)}, JSON.stringify(args) + "\\n");`,
    `if (JSON.stringify(args) !== ${JSON.stringify(JSON.stringify(PLANNED_CALL))}) {`,
    '  process.stderr.write("pnpm stand-in: unplanned call: " + args.join(" ") + "\\n");',
    "  process.exit(64);",
    "}",
    `process.stdout.write(${JSON.stringify(reply.stdout)});`,
    `process.stderr.write(${JSON.stringify(reply.stderr)});`,
    `process.exitCode = ${String(reply.exit)};`,
    "",
  ].join("\n");

let scratch = "";

beforeEach(() => {
  scratch = mkdtempSync(path.join(tmpdir(), "knip-ratchet-test-"));
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

const callsLog = (): string => path.join(scratch, "pnpm-calls.log");

const writeBaseline = (findings: readonly Finding[]): void => {
  writeFileSync(path.join(scratch, BASELINE_FILE), makeBaseline(findings));
};

/** Starts the gate once, with the stand-in `pnpm` as the only command its `PATH` holds. */
const runGate = (reply: LauncherReply, args: readonly string[] = []): GateRun => {
  const bin = path.join(scratch, "bin");
  mkdirSync(bin);
  writeFileSync(path.join(bin, "pnpm"), launcherStandIn(reply, callsLog()), { mode: 0o755 });
  const result = spawnSync(process.execPath, [GATE_SCRIPT, ...args], {
    cwd: scratch,
    encoding: "utf8",
    env: { PATH: bin },
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
};

/** Each call the stand-in received, as its argument list, in order. */
const launcherCalls = (): string[][] =>
  existsSync(callsLog())
    ? readFileSync(callsLog(), "utf8")
        .trimEnd()
        .split("\n")
        .map((line) => JSON.parse(line) as string[])
    : [];

const lastLine = (text: string): string => text.trimEnd().split("\n").at(-1) ?? "";

describe("scripts/knip-ratchet.mjs", () => {
  it("starts knip once, through pnpm exec with the JSON reporter", () => {
    const finding = makeFinding();
    writeBaseline([finding]);

    runGate(makeReply({ stdout: makeReport([finding]) }));

    expect(launcherCalls()).toEqual([[...PLANNED_CALL]]);
  });

  it("exits 0 counting the baseline's findings, not the report's, when every reported one is in it", () => {
    const reported = makeFinding();
    writeBaseline([reported, makeFinding({ category: "dependencies", name: "left-pad" })]);

    const run = runGate(makeReply({ stdout: makeReport([reported]) }));

    expect(run.status).toBe(0);
    expect(lastLine(run.stdout)).toBe(
      "✓ knip ratchet: 0 regressions (2 tracked baseline findings pending burn-down)."
    );
  });

  it("exits 1 naming the one finding the baseline does not hold", () => {
    const known = makeFinding();
    const added = makeFinding({ name: "addedExport" });
    writeBaseline([known]);

    const run = runGate(makeReply({ stdout: makeReport([known, added]) }));

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("✖ 1 NEW dead-code finding(s) (not in baseline):");
    expect(run.stderr.split("\n").filter((line) => line.startsWith("  "))).toEqual([
      `  ${keyOf(added)}`,
    ]);
  });

  it.each([
    ["fails, as for a command that is not installed", makeReply(MISSING_KNIP)],
    ["exits 0", makeReply({ ...MISSING_KNIP, stderr: "", exit: 0 })],
  ])(
    "exits 1 saying knip produced nothing to read when its launcher prints nothing and %s",
    (_case, reply) => {
      writeBaseline([makeFinding()]);

      const run = runGate(reply);

      expect(run.status).toBe(1);
      expect(run.stderr).toContain("knip produced nothing to read");
    }
  );

  it("exits 1 with --write and leaves the baseline on disk unchanged when its launcher prints no report", () => {
    writeBaseline([makeFinding()]);
    const before = readFileSync(path.join(scratch, BASELINE_FILE), "utf8");

    const run = runGate(makeReply(MISSING_KNIP), ["--write"]);

    expect({
      status: run.status,
      baseline: readFileSync(path.join(scratch, BASELINE_FILE), "utf8"),
    }).toEqual({ status: 1, baseline: before });
  });

  it("writes the findings knip reports as the baseline with --write, replacing the one on disk", () => {
    writeBaseline([makeFinding({ name: "removedExport" })]);
    const reported = [
      makeFinding({ file: "packages/ui/src/zeta.ts", name: "zetaExport" }),
      makeFinding({ file: "apps/admin/lib/alpha.ts", name: "alphaExport" }),
    ];

    const run = runGate(makeReply({ stdout: makeReport(reported) }), ["--write"]);

    const written = JSON.parse(readFileSync(path.join(scratch, BASELINE_FILE), "utf8")) as {
      count: number;
      keys: string[];
    };
    expect({ status: run.status, count: written.count, keys: written.keys }).toEqual({
      status: 0,
      count: 2,
      keys: reported.map(keyOf).sort(),
    });
  });
});
