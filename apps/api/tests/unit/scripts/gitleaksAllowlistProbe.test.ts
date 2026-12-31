/**
 * @file gitleaksAllowlistProbe.test.ts
 * @description Holds `.gitleaks.toml` to no exemption, and `.gitleaksignore` to texts of named
 *   commits, so a line written today is always read; and pins how
 *   `scripts/testing/gitleaks-allowlist-probe.mjs` compares a report with what it planted. gitleaks
 *   itself runs in the gitleaks job, where the probe plants its keys; here both files are read as
 *   text. The cases of the command start it with a stand-in `gitleaks` as the only command of its
 *   `PATH`.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));

const SCRIPT = path.join(REPO_ROOT, "scripts/testing/gitleaks-allowlist-probe.mjs");

/** One line of one file, and the rule that reports it. */
interface Site {
  readonly file: string;
  readonly line: number;
  readonly rule: string;
}

/** What the suite reads of the probe. */
interface ProbeModule {
  readonly CASES: readonly {
    readonly file: string;
    readonly planted: readonly { readonly rule: string; readonly text: string }[];
  }[];
  readonly compareSites: (planted: readonly Site[], reported: readonly Site[]) => string[];
  readonly plantedKey: (length: number) => string;
}

const { CASES, compareSites, plantedKey } = (await import(SCRIPT)) as ProbeModule;

/** The lines of a file of the root, without its comments and its blank lines. */
const entriesOf = (file: string): string[] =>
  readFileSync(path.join(REPO_ROOT, file), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"));

/** A site of the default rule. */
const makeSite = (overrides: Partial<Site> = {}): Site => ({
  file: "a.ts",
  line: 2,
  rule: "generic-api-key",
  ...overrides,
});

describe("the exemptions of gitleaks", () => {
  it("are none in its configuration, which is the default ruleset and nothing else", () => {
    expect(entriesOf(".gitleaks.toml")).toEqual(["[extend]", "useDefault = true"]);
  });

  it("name each a commit, so none hides its line in any other", () => {
    const entries = entriesOf(".gitleaksignore");

    expect(entries.filter((entry) => !/^[0-9a-f]{40}:[^:]+:[a-z-]+:\d+$/.test(entry))).toEqual([]);
    expect(new Set(entries).size).toBe(entries.length);
  });
});

describe("the source tree", () => {
  it("holds no comment that makes gitleaks pass over its line", () => {
    const marker = ["gitleaks", "allow"].join(":");
    const { status, stdout } = spawnSync("git", ["grep", "-n", "-i", "-F", marker], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });

    expect({ status, stdout }).toEqual({ status: 1, stdout: "" });
  });
});

describe("gitleaks allowlist probe", () => {
  it("reports nothing when each planted key, and only it, was found", () => {
    expect(compareSites([makeSite()], [makeSite()])).toEqual([]);
  });

  it("names a planted key gitleaks missed and another line it reported", () => {
    expect(compareSites([makeSite()], [makeSite({ line: 1 })])).toEqual([
      "missed the key at a.ts:2 (generic-api-key)",
      "reported a.ts:1 (generic-api-key)",
    ]);
  });

  it("misses a key that another rule reported, and takes a second rule on its line", () => {
    const other = makeSite({ rule: "stripe-access-token" });

    expect(compareSites([makeSite()], [other])).toEqual([
      "missed the key at a.ts:2 (generic-api-key)",
    ]);
    expect(compareSites([makeSite()], [makeSite(), other])).toEqual([]);
  });

  it("plants keys that repeat no character, so their entropy never varies", () => {
    expect(new Set(plantedKey(32)).size).toBe(32);
  });
});

describe("gitleaks allowlist probe, as a process", () => {
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(path.join(tmpdir(), "gitleaks-probe-suite-"));
  });
  afterEach(() => {
    rmSync(bin, { recursive: true, force: true });
  });

  /** Starts the probe with a stand-in `gitleaks` of the given body. */
  const start = (body: string) => {
    writeFileSync(path.join(bin, "gitleaks"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { PATH: bin } });
  };

  it("exits 1 and names every planted key when gitleaks reports none", () => {
    const { status, stdout } = start(`for last; do :; done; echo '[]' > "$last"`);

    expect(status).toBe(1);
    expect(stdout.match(/missed the key at/g)).toHaveLength(
      CASES.flatMap(({ planted }) => planted).length
    );
  });

  it("exits 3 when gitleaks leaves no report", () => {
    const { status, stdout } = start("exit 1");

    expect(status).toBe(3);
    expect(stdout).toContain("The gitleaks probe did not run");
  });
});
