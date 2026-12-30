/**
 * @file gitleaksAllowlistProbe.test.ts
 * @description Holds `.gitleaks.toml` and the cases of `scripts/testing/gitleaks-allowlist-probe.mjs`
 *   together, and pins how the probe compares a report with what it planted. gitleaks itself runs
 *   in the gitleaks job, where the probe plants its keys; here the configuration is read as text,
 *   so an allowlist that could hide a whole file, or that no case proves, is red before that job.
 *   The cases of the command start it with a stand-in `gitleaks` as the only command of its `PATH`.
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
    readonly allowlisted: boolean;
    readonly planted: readonly { readonly rule: string; readonly text: string }[];
  }[];
  readonly compareSites: (planted: readonly Site[], reported: readonly Site[]) => string[];
  readonly plantedKey: (length: number) => string;
}

const { CASES, compareSites, plantedKey } = (await import(SCRIPT)) as ProbeModule;

/** The keys an allowlist sets, and the literals of its `paths` and `regexes`. */
interface Allowlist {
  readonly keys: readonly string[];
  readonly paths: readonly string[];
  readonly regexes: readonly string[];
  readonly text: string;
}

/** The literals of one array of an allowlist, without its comments. */
const literalsOf = (text: string, key: string): string[] => {
  const array = new RegExp(`^${key} = \\[(.*?)\\]$`, "ms").exec(text)?.[1] ?? "";
  return [...array.replaceAll(/^\s*#.*$/gm, "").matchAll(/'''(.*?)'''/g)].flatMap(
    ([, literal]) => literal ?? []
  );
};

const allowlists: Allowlist[] = readFileSync(path.join(REPO_ROOT, ".gitleaks.toml"), "utf8")
  .split(/^\[\[allowlists\]\]$/m)
  .slice(1)
  .map((text) => ({
    text,
    keys: [...text.matchAll(/^(\w+) = /gm)].flatMap(([, key]) => key ?? []),
    paths: literalsOf(text, "paths"),
    regexes: literalsOf(text, "regexes"),
  }));
const scoped = allowlists.filter(({ keys }) => keys.includes("regexes"));

/** A site of the default rule. */
const makeSite = (overrides: Partial<Site> = {}): Site => ({
  file: "a.ts",
  line: 2,
  rule: "generic-api-key",
  ...overrides,
});

describe(".gitleaks.toml", () => {
  it("allows a text only on a path, on the line and for named rules", () => {
    expect(scoped).toHaveLength(2);
    for (const { keys, text } of scoped) {
      expect(keys).toEqual(expect.arrayContaining(["paths", "targetRules"]));
      expect(text).toMatch(/^condition = "AND"$/m);
      expect(text).toMatch(/^regexTarget = "line"$/m);
    }
  });

  it("allows no whole commit, which would hide every line it added", () => {
    expect(allowlists.filter(({ keys }) => keys.includes("commits"))).toEqual([]);
  });

  it("holds no stopword, which would hide a key wherever it sits", () => {
    expect(allowlists.filter(({ keys }) => keys.includes("stopwords"))).toEqual([]);
  });

  it("has a planted key for every rule an allowlist acts on, in the file it names", () => {
    const unproven = scoped.flatMap(({ text, paths }) => {
      const rules = [...(/^targetRules = \[(.*)\]$/m.exec(text)?.[1] ?? "").matchAll(/"(.*?)"/g)];
      return paths.flatMap((pattern) => {
        const planted = CASES.filter(({ file }) => new RegExp(pattern).test(file)).flatMap(
          (entry) => entry.planted.map(({ rule }) => rule)
        );
        return rules.flatMap(([, rule]) => (planted.includes(rule ?? "") ? [] : [rule]));
      });
    });

    expect(unproven).toEqual([]);
  });

  it("allows no text that its file does not hold, in a file the probe plants a key in", () => {
    const probed = CASES.filter(({ allowlisted }) => allowlisted).map(({ file }) => file);
    const unproven = scoped.flatMap(({ paths, regexes }) =>
      paths.flatMap((pattern) => {
        const file = probed.find((candidate) => new RegExp(pattern).test(candidate));
        const lines =
          file === undefined ? [] : readFileSync(path.join(REPO_ROOT, file), "utf8").split("\n");
        return regexes.filter((text) => !lines.some((line) => new RegExp(text).test(line)));
      })
    );

    expect(unproven).toEqual([]);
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
