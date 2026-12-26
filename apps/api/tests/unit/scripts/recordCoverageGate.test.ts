/**
 * @file recordCoverageGate.test.ts
 * @description Pins `scripts/testing/record-coverage-gate.mjs`, fitness #54, the gate behind
 *   `pnpm check:record-coverage`: every test block a pull request deletes or rewrites, read from
 *   the base and head `ledger.json`, is moved, a live-tier or no-collector block, a deletion only
 *   Playwright ran, a behaviour change by a direct
 *   import of a changed source (a portal's own `@/` alias included, no other mapping of a portal
 *   config, each mapping read on the side the block is read at) or by one hop through a test
 *   helper of the base ledger that the change modifies or deletes, covered by a committed
 *   mutation-diff record with the same hashes and a GAIN, SAFE, UNREACHED or BEHAVIOUR-CHANGED
 *   verdict; anything else is refused by name. Every
 *   case builds its own git repository in a scratch directory, a base commit and a head commit
 *   carrying fixture ledgers, records and test files, so the suite measures the rule and never
 *   this repository.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, describe, expect, it } from "vitest";

type Outcome = { exitCode: number; lines: string[] };
type Run = { code: number; stdout: string; stderr: string };
/** The module's surface; a literal import of an untyped `.mjs` would be an implicit any. */
type GateModule = {
  runGate: (input: { root: string; baseRef: string }) => Outcome;
  main: (
    argv: readonly string[],
    seams?: { root?: string; env?: Readonly<Record<string, string | undefined>> }
  ) => Run;
};
type Tree = Readonly<Record<string, string | null>>;
type Row = {
  path: string;
  shape: "test";
  framework: string;
  collectors: string[];
  blocks: { id: string; bodyHash: string }[];
};
/** A row the ledger holds for a test helper: a file of the tests with no block and no collector. */
type HelperRow = {
  path: string;
  shape: "helper";
  framework: null;
  collectors: null;
  blocks: [];
};
type Hashes = { base: string | null; head: string | null };

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const { runGate, main } = (await import(
  path.join(REPO_ROOT, "scripts/testing/record-coverage-gate.mjs")
)) as GateModule;
const LEDGER = "ledger.json";
const RECORD = "docs/development/testing-refoundation/mutations/slice.record.json";
const TEST = "pkg/tests/a.test.ts";
const MOVED_TO = "pkg/tests/b.test.ts";
const SOURCE = "pkg/src/sub.ts";
const SCRIPT_TEST = "apps/api/tests/unit/scripts/gate.test.ts";
const SCRIPT = "scripts/testing/record-coverage-gate.mjs";
const BASE_CONFIG = "tsconfig.base.json";
const ADMIN_CONFIG = "apps/admin/tsconfig.json";
const CLIENT_CONFIG = "apps/client/tsconfig.json";
const ADMIN_TEST = "apps/admin/tests/unit/hooks/useLibrary.test.tsx";
const ADMIN_SUBJECT = "apps/admin/hooks/api/useLibrary.ts";
const CLIENT_TEST = "apps/client/tests/unit/hooks/useLibrary.test.tsx";
const API_TEST = "apps/api/tests/unit/useLibrary.test.ts";
const ONE = `${TEST}::one`;
const TWO = `${TEST}::two`;
const H1 = "1".repeat(64);
const H2 = "2".repeat(64);
const H3 = "3".repeat(64);
const H4 = "4".repeat(64);
const H5 = "5".repeat(64);
const H9 = "9".repeat(64);
const LIVE_TEST = "pkg/tests/live.test.ts";
const QUARANTINED_TEST = "pkg/tests/quarantined.test.ts";

let root = "";
let scratch: string[] = [];

afterEach(() => {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
  scratch = [];
});

const gitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CEILING_DIRECTORIES: path.dirname(root),
});
const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: root, env: gitEnvironment(), encoding: "utf8" });

const VITEST = "vitest:pkg/vitest.config.ts";
const INTEGRATION = "node:apps/api/scripts/run-tests.sh#integration";
const LIVE_TIER = "node:apps/api/scripts/run-tests.sh#live";
const PLAYWRIGHT = "playwright:pkg/playwright.config.ts";

const row = (
  blocks: Readonly<Record<string, string>>,
  file = TEST,
  collectors: readonly string[] = [VITEST]
): Row => ({
  path: file,
  shape: "test",
  framework: collectors.some((label) => label.startsWith("vitest:")) ? "vitest" : "node",
  collectors: [...collectors],
  blocks: Object.entries(blocks).map(([title, bodyHash]) => ({
    id: `${file}::${title}`,
    bodyHash,
  })),
});
/** A row of node:test's live tier and a row no collector runs, the population the gate's
 *  `--retire-check` reads on the head ledger. */
const LIVE_ROW = row({ live: H4 }, LIVE_TEST, [LIVE_TIER]);
const QUARANTINED_ROW = row({ quarantined: H5 }, QUARANTINED_TEST, []);
/** A row Playwright runs, the population that keeps the playwright class. */
const PLAYWRIGHT_ROW = row({}, "pkg/e2e/flow.spec.ts", [PLAYWRIGHT]);
const helperRow = (file: string): HelperRow => ({
  path: file,
  shape: "helper",
  framework: null,
  collectors: null,
  blocks: [],
});
const ledger = (rows: readonly (Row | HelperRow)[], population: readonly Row[] = []): string =>
  `${JSON.stringify({ version: 1, summary: {}, slices: {}, files: [...rows, ...population] }, null, 2)}\n`;
/**
 * A test text as the script suites write it: beside its framework it imports `node:child_process`
 * and `node:path`, to drive a script as a process by its path; `lines` add what a case needs.
 */
const testText = (lines = ""): string =>
  `import { execFileSync } from "node:child_process";\nimport path from "node:path";\nimport { describe, expect, it } from "vitest";\n${lines}\ndescribe("s", () => {\n  it("one", () => {\n    expect(1).toBe(1);\n  });\n});\n`;
/** An ordinary test: it imports its subject, a source no case changes, by a relative specifier. */
const ordinaryTestText = (): string =>
  `import { describe, expect, it } from "vitest";\nimport { subject } from "../src/subject.js";\n\ndescribe("s", () => {\n  it("one", () => {\n    expect(subject).toBe(1);\n  });\n});\n`;
const caseOf = (
  id: string,
  kind: string,
  verdict: string,
  bodyHash: Hashes
): Record<string, unknown> => ({
  id: `case-${kind}`,
  kind,
  verdict,
  ...(verdict === "UNDECIDED" ? { reason: "base-red-clean" } : {}),
  scope: { base: [TEST], head: [TEST] },
  red: { base: [], head: [] },
  blocks: [{ id, bodyHash }],
});
const record = (cases: readonly Record<string, unknown>[]): string =>
  `${JSON.stringify({ version: 1, head: "worktree", base: "0".repeat(40), cases }, null, 2)}\n`;

const BASE: Tree = {
  [LEDGER]: ledger([row({ one: H1, two: H2 })]),
  [TEST]: ordinaryTestText(),
  [SOURCE]: "export const sub = 1;\n",
  [LIVE_TEST]: ordinaryTestText(),
  [QUARANTINED_TEST]: ordinaryTestText(),
};
const DELETED: Tree = { [LEDGER]: ledger([row({ one: H1 })]) };
const REWRITTEN: Tree = { [LEDGER]: ledger([row({ one: H1, two: H3 })]) };

const writeTree = (tree: Tree): void => {
  for (const [file, content] of Object.entries(tree)) {
    const full = path.join(root, file);
    if (content === null) {
      rmSync(full, { force: true });
    } else {
      mkdirSync(path.dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
  }
};

/** Commits the base tree, then the head tree over it, and returns the base commit. */
const plant = (head: Tree, base: Tree = BASE): string => {
  root = mkdtempSync(path.join(tmpdir(), "record-coverage-"));
  scratch.push(root);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "suite@example.invalid");
  git("config", "user.name", "suite");
  writeTree(base);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const sha = git("rev-parse", "HEAD").trim();
  writeTree(head);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "head");
  return sha;
};

const summary = (
  base: string,
  counts: Readonly<Partial<Record<"c" | "m" | "l" | "q" | "p" | "b" | "r", number>>>
): string => {
  const { c = 0, m = 0, l = 0, q = 0, p = 0, b = 0, r = 0 } = counts;
  return (
    `record-coverage-gate: ${c + m + l + q + p + b + r} bound blocks against ${base} (${base}): ` +
    `${c} covered, ${m} moved, ${l} live, ${q} no-collector, ${p} playwright, ` +
    `${b} behaviour change, ${r} refused`
  );
};
const line = (text: string): string => `record-coverage-gate: ${text}`;

describe("record-coverage-gate: covered blocks", () => {
  it("passes a pull request that deletes and rewrites no block", () => {
    const base = plant({ [SOURCE]: "export const sub = 2;\n" });
    expect(runGate({ root, baseRef: base })).toEqual({ exitCode: 0, lines: [summary(base, {})] });
  });

  it("covers a deleted block with a SAFE record whose hashes equal the ledgers", () => {
    const base = plant({
      ...DELETED,
      [RECORD]: record([caseOf(TWO, "deletion", "SAFE", { base: H2, head: null })]),
    });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [summary(base, { c: 1 })],
    });
  });

  it("covers a deleted block with an UNREACHED record whose hashes equal the ledgers", () => {
    const base = plant({
      ...DELETED,
      [RECORD]: record([caseOf(TWO, "deletion", "UNREACHED", { base: H2, head: null })]),
    });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [summary(base, { c: 1 })],
    });
  });

  it("covers a rewritten block with a GAIN record whose hashes equal the ledgers", () => {
    const base = plant({
      ...REWRITTEN,
      [RECORD]: record([caseOf(TWO, "rewrite", "GAIN", { base: H2, head: H3 })]),
    });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [summary(base, { c: 1 })],
    });
  });

  it.each([
    ["deletion", DELETED, { base: H2, head: null }],
    ["rewrite", REWRITTEN, { base: H2, head: H3 }],
  ] as const)(
    "lists a %s block with a BEHAVIOUR-CHANGED record as a behaviour change, exit 0",
    (kind, tree, hashes) => {
      const base = plant({
        ...tree,
        [RECORD]: record([caseOf(TWO, kind, "BEHAVIOUR-CHANGED", hashes)]),
      });
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 0,
        lines: [
          summary(base, { b: 1 }),
          line(`behaviour change: ${TWO} (${kind}): BEHAVIOUR-CHANGED in ${RECORD}`),
        ],
      });
    }
  );
});

describe("record-coverage-gate: refused blocks", () => {
  it("refuses a deleted block with no record, exit 1, though no mutations directory exists", () => {
    const base = plant(DELETED);
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it.each([
    ["the base hash differs", DELETED, "deletion", { base: H9, head: null }],
    ["a deletion records a head hash", DELETED, "deletion", { base: H2, head: H3 }],
    ["the head hash differs", REWRITTEN, "rewrite", { base: H2, head: H9 }],
  ] as const)("refuses a stale record when %s", (_label, tree, kind, hashes) => {
    const verdict = kind === "rewrite" ? "GAIN" : "SAFE";
    const base = plant({ ...tree, [RECORD]: record([caseOf(TWO, kind, verdict, hashes)]) });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [
        summary(base, { r: 1 }),
        line(
          `refused: ${TWO} (${kind}): stale-record (${RECORD}): a bodyHash differs from the ledgers, re-run mutation-diff`
        ),
      ],
    });
  });

  it("refuses a record of the wrong kind", () => {
    const base = plant({
      ...REWRITTEN,
      [RECORD]: record([caseOf(TWO, "deletion", "SAFE", { base: H2, head: H3 })]),
    });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [
        summary(base, { r: 1 }),
        line(`refused: ${TWO} (rewrite): wrong-kind (${RECORD}): recorded as a deletion`),
      ],
    });
  });

  it.each([
    ["rewrite", "NO-GAIN"],
    ["rewrite", "BROKEN"],
    ["rewrite", "UNDECIDED"],
    ["rewrite", "SAFE"],
    ["deletion", "LOST"],
    ["deletion", "VACUOUS"],
    ["deletion", "UNDECIDED"],
    ["deletion", "GAIN"],
    ["rewrite", "UNREACHED"],
  ] as const)("refuses a %s whose record says %s", (kind, verdict) => {
    const tree = kind === "rewrite" ? REWRITTEN : DELETED;
    const hashes = { base: H2, head: kind === "rewrite" ? H3 : null };
    const base = plant({ ...tree, [RECORD]: record([caseOf(TWO, kind, verdict, hashes)]) });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [
        summary(base, { r: 1 }),
        line(`refused: ${TWO} (${kind}): failing-verdict: ${verdict} (${RECORD})`),
      ],
    });
  });

  it.each([
    ["is not JSON", "{\n", "it is not JSON"],
    [
      "holds no cases array",
      `${JSON.stringify({ version: 1, head: "worktree", base: "b" })}\n`,
      '"cases" is not an array',
    ],
    [
      "holds a case with no blocks",
      `${JSON.stringify({ version: 1, head: "worktree", base: "b", cases: [{ id: "x", kind: "rewrite", verdict: "GAIN", scope: { base: [], head: [] }, red: { base: [], head: [] } }] })}\n`,
      'case 1 (x): "blocks" is not a list of { id, bodyHash: { base, head } }',
    ],
  ] as const)("exits 1 on a record that %s, naming it", (_label, text, why) => {
    const base = plant({ [RECORD]: text });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, {}), line(`${RECORD} is not a mutation-diff record: ${why}`)],
    });
  });
});

describe("record-coverage-gate: exclusions", () => {
  it("lists a deleted block whose bodyHash reappears under another id as moved", () => {
    const base = plant({
      [LEDGER]: ledger([row({ one: H1 }), row({ two: H2 }, MOVED_TO)]),
    });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { m: 1 }),
        line(`moved: ${TWO} (deletion): its bodyHash reappears as ${MOVED_TO}::two`),
      ],
    });
  });

  it("refuses a deleted block whose bodyHash the head holds only under an id the base held too", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }), row({ copy: H2 }, MOVED_TO)]) },
      { ...BASE, [LEDGER]: ledger([row({ one: H1, two: H2 }), row({ copy: H2 }, MOVED_TO)]) }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it("refuses a node:test integration block with no record, exit 1", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, TEST, [INTEGRATION])]) },
      { ...BASE, [LEDGER]: ledger([row({ one: H1, two: H2 }, TEST, [INTEGRATION])]) }
    );

    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it.each([
    [
      "live",
      [LIVE_TIER],
      { l: 1 },
      "counted, not refused: a live-tier test needs a running API, which mutation-diff does not start",
    ],
    [
      "no-collector",
      [],
      { q: 1 },
      "counted, not refused: no collector runs it, so mutation-diff cannot",
    ],
    [
      "playwright",
      [PLAYWRIGHT],
      { p: 1 },
      "counted, not refused: Playwright runs it against a built portal, which mutation-diff does not start",
    ],
  ] as const)("lists a %s block, counted, never refused", (cls, collectors, counts, detail) => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, TEST, collectors)]) },
      { ...BASE, [LEDGER]: ledger([row({ one: H1, two: H2 }, TEST, collectors)]) }
    );

    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [summary(base, counts), line(`${cls}: ${TWO} (deletion): ${detail}`)],
    });
  });

  it("refuses a rewritten block that Playwright runs with no record, exit 1", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1, two: H3 }, TEST, [PLAYWRIGHT])]) },
      { ...BASE, [LEDGER]: ledger([row({ one: H1, two: H2 }, TEST, [PLAYWRIGHT])]) }
    );

    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (rewrite): no-record`)],
    });
  });

  it("refuses a deleted block with no record when another runner beside Playwright runs its file", () => {
    const collectors = [PLAYWRIGHT, VITEST];
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, TEST, collectors)]) },
      { ...BASE, [LEDGER]: ledger([row({ one: H1, two: H2 }, TEST, collectors)]) }
    );

    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it.each([
    [
      "live",
      [QUARANTINED_ROW, PLAYWRIGHT_ROW],
      "the live class matches no ledger row: delete it (its tier left the tree)",
    ],
    [
      "no-collector",
      [LIVE_ROW, PLAYWRIGHT_ROW],
      "the no-collector class matches no ledger row: delete it (its files left the quarantine)",
    ],
    [
      "playwright",
      [LIVE_ROW, QUARANTINED_ROW],
      "the playwright class matches no ledger row: delete it (no test of the ledger runs under Playwright alone)",
    ],
  ] as const)(
    "fails under --retire-check, exit 1, once the head ledger holds no row of the %s class",
    (_cls, population, problem) => {
      const base = plant({ [LEDGER]: ledger([row({ one: H1, two: H2 })], population) });

      const result = main(["--retire-check"], { root, env: { FITNESS_BASE_REF: base } });

      expect([result.code, result.stdout]).toEqual([1, `${summary(base, {})}\n${line(problem)}\n`]);
    }
  );

  it("passes under --retire-check a head ledger that holds a live-tier row, a row no collector runs and a row Playwright runs", () => {
    const base = plant({
      [LEDGER]: ledger([row({ one: H1, two: H2 })], [LIVE_ROW, QUARANTINED_ROW, PLAYWRIGHT_ROW]),
    });

    const result = main(["--retire-check"], { root, env: { FITNESS_BASE_REF: base } });

    expect([result.code, result.stdout]).toEqual([0, `${summary(base, {})}\n`]);
  });

  it("skips the class check without --retire-check, so a head ledger with neither row passes", () => {
    const base = plant({ [LEDGER]: ledger([row({ one: H1, two: H2 })]) });

    const result = main([], { root, env: { FITNESS_BASE_REF: base } });

    expect([result.code, result.stdout]).toEqual([0, `${summary(base, {})}\n`]);
  });

  it("lists as a behaviour change a deleted file whose base text imports a changed source by a relative specifier", () => {
    const base = plant(
      { [LEDGER]: ledger([]), [TEST]: null, [SOURCE]: "export const sub = 2;\n" },
      { ...BASE, [TEST]: testText('import { sub } from "../src/sub.js";') }
    );
    const detail = `its test imports ${SOURCE}, which this pull request changes`;
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 2 }),
        line(`behaviour change: ${ONE} (deletion): ${detail}`),
        line(`behaviour change: ${TWO} (deletion): ${detail}`),
      ],
    });
  });

  it("lists as a behaviour change a rewrite whose head text imports a changed source by a path-mapped specifier", () => {
    const base = plant(
      {
        ...REWRITTEN,
        [TEST]: testText('import { sub } from "@pkg/sub";'),
        [SOURCE]: "export const sub = 2;\n",
      },
      {
        ...BASE,
        "tsconfig.base.json": `${JSON.stringify({ compilerOptions: { paths: { "@pkg/*": ["./pkg/src/*"] } } })}\n`,
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${TWO} (rewrite): its test imports ${SOURCE}, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses a rewrite whose head text names a changed source only in a string literal", () => {
    const base = plant(
      {
        ...REWRITTEN,
        [TEST]: testText('const subject = path.join(ROOT, "pkg/src/sub.ts");'),
        [SOURCE]: "export const sub = 2;\n",
      },
      BASE
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (rewrite): no-record`)],
    });
  });

  it("lists as a behaviour change a deleted block whose scripts suite names a changed script in a string literal", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, SCRIPT_TEST)]), [SCRIPT]: "export const gate = 2;\n" },
      {
        ...BASE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }, SCRIPT_TEST)]),
        [SCRIPT_TEST]: testText(`const gate = path.join(ROOT, "${SCRIPT}");`),
        [SCRIPT]: "export const gate = 1;\n",
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${SCRIPT_TEST}::two (deletion): its test names ${SCRIPT} in a string literal, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses a deleted block whose scripts suite names the changed script only in its comments", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, SCRIPT_TEST)]), [SCRIPT]: "export const gate = 2;\n" },
      {
        ...BASE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }, SCRIPT_TEST)]),
        [SCRIPT_TEST]: testText(
          `/**\n * @file Pins \`${SCRIPT}\`.\n */\n// reads "${SCRIPT}" by path`
        ),
        [SCRIPT]: "export const gate = 1;\n",
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("keeps a literal that holds a comment marker, so a file URL to the changed script still counts", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, SCRIPT_TEST)]), [SCRIPT]: "export const gate = 2;\n" },
      {
        ...BASE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }, SCRIPT_TEST)]),
        [SCRIPT_TEST]: testText(`const gate = new URL("file:///repo/${SCRIPT}"); // the gate`),
        [SCRIPT]: "export const gate = 1;\n",
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${SCRIPT_TEST}::two (deletion): its test names ${SCRIPT} in a string literal, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses that deletion when the script its scripts suite names is unchanged", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1 }, SCRIPT_TEST)]) },
      {
        ...BASE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }, SCRIPT_TEST)]),
        [SCRIPT_TEST]: testText(`const gate = path.join(ROOT, "${SCRIPT}");`),
        [SCRIPT]: "export const gate = 1;\n",
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  /** Plants a deleted block of the scripts suite whose base text is `body`, with the gate script changed. */
  const planScriptSuite = (body: string): string =>
    plant(
      { [LEDGER]: ledger([row({ one: H1 }, SCRIPT_TEST)]), [SCRIPT]: "export const gate = 2;\n" },
      {
        ...BASE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }, SCRIPT_TEST)]),
        [SCRIPT_TEST]: testText(body),
        [SCRIPT]: "export const gate = 1;\n",
      }
    );

  it("lists as a behaviour change a deleted block whose scripts suite names a changed script only through the literal arguments of path.join", () => {
    const base = planScriptSuite(
      'const gate = path.join(ROOT, "scripts", "testing", "record-coverage-gate.mjs");'
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${SCRIPT_TEST}::two (deletion): its test names ${SCRIPT} in a string literal, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses that deletion when a non-literal argument of path.join breaks the run", () => {
    const base = planScriptSuite(
      'const gate = path.join(ROOT, "scripts", dir, "record-coverage-gate.mjs");'
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("refuses that deletion when the path.join call sits only in a comment", () => {
    const base = planScriptSuite(
      '// path.join(ROOT, "scripts", "testing", "record-coverage-gate.mjs")\n/* path.join("scripts", "testing", "record-coverage-gate.mjs") */'
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("refuses that deletion when the path.join text sits only inside a single-quoted string literal", () => {
    const base = planScriptSuite(
      `const fixture = 'path.join("scripts", "testing", "record-coverage-gate.mjs")';`
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("refuses that deletion when the path.join text sits only inside a template literal", () => {
    const base = planScriptSuite(
      'const fixture = `path.join("scripts", "testing", "record-coverage-gate.mjs")`;'
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("refuses that deletion when the literal run of path.join names no changed source", () => {
    const base = planScriptSuite(
      'const other = path.join(ROOT, "scripts", "testing", "other.mjs");'
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("refuses that deletion when the callee only ends with the name path.join", () => {
    const base = planScriptSuite(
      'const gate = xpath.join(ROOT, "scripts", "testing", "record-coverage-gate.mjs");'
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${SCRIPT_TEST}::two (deletion): no-record`)],
    });
  });

  it("reads a rewrite's imports at the head, so an import only the base held excludes nothing", () => {
    const base = plant(
      { ...REWRITTEN, [TEST]: testText(), [SOURCE]: "export const sub = 2;\n" },
      { ...BASE, [TEST]: testText('import { sub } from "../src/sub.js";') }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (rewrite): no-record`)],
    });
  });
});

/** A portal's own config as both portals write it: `@/*` maps into the portal's own directory. */
const PORTAL_CONFIG = `${JSON.stringify({
  extends: "../../tsconfig.base.json",
  compilerOptions: { paths: { "@/*": ["./*"] } },
})}\n`;
const PORTAL_CONFIGS: Tree = { [ADMIN_CONFIG]: PORTAL_CONFIG, [CLIENT_CONFIG]: PORTAL_CONFIG };
/**
 * The customer portal's config as `apps/client/tsconfig.json` writes it: beside its own `@/*`, it
 * maps shared packages, mappings a portal defines for packages and not for itself.
 */
const CLIENT_CONFIG_WITH_PACKAGES = `${JSON.stringify({
  extends: "../../tsconfig.base.json",
  compilerOptions: {
    paths: {
      "@/*": ["./*"],
      "@providers/instagram/*": ["../../packages/providers/instagram/*"],
      "@packages/ui": ["../../packages/ui/src/index.ts"],
      "@packages/ui/*": ["../../packages/ui/src/*"],
    },
  },
})}\n`;
/** A test under a sibling of the administrator portal's directory whose name begins with it. */
const ADMIN_SIBLING_TEST = "apps/admin-legacy/tests/unit/hooks/useLibrary.test.tsx";

/**
 * Plants a test whose base text imports the administrator portal's subject by `@/`, then a head
 * that deletes the test's block `two` and applies `head`; `configs` are the portal configs both
 * sides hold.
 */
const plantPortalSuite = (test: string, head: Tree, configs: Tree = PORTAL_CONFIGS): string =>
  plant(
    { [LEDGER]: ledger([row({ one: H1 }, test)]), ...head },
    {
      ...BASE,
      ...configs,
      [LEDGER]: ledger([row({ one: H1, two: H2 }, test)]),
      [test]: testText('import { useLibrary } from "@/hooks/api/useLibrary";'),
      [ADMIN_SUBJECT]: "export const useLibrary = 1;\n",
    }
  );

describe("record-coverage-gate: a portal's own alias", () => {
  it("lists as a behaviour change a deleted block of a portal test that imports by @/ a source the change deletes", () => {
    const base = plantPortalSuite(ADMIN_TEST, { [ADMIN_SUBJECT]: null });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${ADMIN_TEST}::two (deletion): its test imports ${ADMIN_SUBJECT}, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses with no-record a deleted block of a portal test whose @/ imports name only sources the change does not touch", () => {
    const base = plantPortalSuite(ADMIN_TEST, { [SOURCE]: "export const sub = 2;\n" });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${ADMIN_TEST}::two (deletion): no-record`)],
    });
  });

  it.each([
    ["a test of the other portal", CLIENT_TEST],
    ["a test of the API", API_TEST],
    ["a test under a sibling directory whose name begins with the portal's", ADMIN_SIBLING_TEST],
  ] as const)(
    "refuses with no-record %s that imports by @/ the path of the administrator portal's deleted source",
    (_label, test) => {
      const base = plantPortalSuite(test, { [ADMIN_SUBJECT]: null });
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 1,
        lines: [summary(base, { r: 1 }), line(`refused: ${test}::two (deletion): no-record`)],
      });
    }
  );

  it("refuses with no-record a portal test that imports by @/ a deleted source when the portal has no tsconfig.json", () => {
    const base = plantPortalSuite(ADMIN_TEST, { [ADMIN_SUBJECT]: null }, {});
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${ADMIN_TEST}::two (deletion): no-record`)],
    });
  });

  it.each([
    [
      "imports by @packages/ui/<path>",
      'import { ChannelMultiSelect } from "@packages/ui/components/business/ChannelMultiSelect";',
      "packages/ui/src/components/business/ChannelMultiSelect.tsx",
    ],
    [
      'names only by typeof import("@packages/ui") inside a vi.mock factory',
      'vi.mock("@packages/ui", async (original) => ({ ...(await original<typeof import("@packages/ui")>()) }));',
      "packages/ui/src/index.ts",
    ],
    [
      "imports by @providers/instagram/<path>",
      'import { publish } from "@providers/instagram/scripts/publish";',
      "packages/providers/instagram/scripts/publish.ts",
    ],
  ] as const)(
    "refuses with no-record a deleted block of a client test that %s a source the change modifies, through a mapping of the client's config other than @/*",
    (_label, link, source) => {
      const base = plant(
        { [LEDGER]: ledger([row({ one: H1 }, CLIENT_TEST)]), [source]: "export const x = 2;\n" },
        {
          ...BASE,
          [ADMIN_CONFIG]: PORTAL_CONFIG,
          [CLIENT_CONFIG]: CLIENT_CONFIG_WITH_PACKAGES,
          [LEDGER]: ledger([row({ one: H1, two: H2 }, CLIENT_TEST)]),
          [CLIENT_TEST]: testText(link),
          [source]: "export const x = 1;\n",
        }
      );
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 1,
        lines: [
          summary(base, { r: 1 }),
          line(`refused: ${CLIENT_TEST}::two (deletion): no-record`),
        ],
      });
    }
  );
});

const HELPER = "pkg/tests/a.test-helpers.ts";
const SECOND_HELPER = "pkg/tests/b.test-helpers.ts";
const MIDDLE_TEST = "pkg/tests/b.test.ts";
const OTHER_SOURCE = "pkg/src/other.ts";
const REEXPORTS_SOURCE = 'export * from "../src/sub.js";\n';

/**
 * Plants `TEST` importing `HELPER` alone, both its blocks at the base, with `files` and the ledger
 * rows `rows` beside it; the head deletes block `two`, applies `head` and holds the rows `headRows`.
 */
const plantHelperSuite = (
  files: Tree,
  rows: readonly (Row | HelperRow)[],
  head: Tree,
  headRows: readonly (Row | HelperRow)[]
): string =>
  plant(
    { [LEDGER]: ledger([row({ one: H1 }), ...headRows]), ...head },
    {
      ...BASE,
      [TEST]: testText('import { makeJob } from "./a.test-helpers.js";'),
      ...files,
      [LEDGER]: ledger([row({ one: H1, two: H2 }), ...rows]),
    }
  );

describe("record-coverage-gate: one hop through a changed test helper", () => {
  it("lists as a behaviour change a deleted block whose test imports a deleted helper row that imports a deleted source", () => {
    const base = plantHelperSuite(
      { [HELPER]: REEXPORTS_SOURCE },
      [helperRow(HELPER)],
      { [HELPER]: null, [SOURCE]: null },
      []
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${TWO} (deletion): its test imports ${HELPER}, a changed test helper that imports ${SOURCE}, which this pull request changes`
        ),
      ],
    });
  });

  it("lists as a behaviour change a rewrite whose test imports a helper row the head changes, which imports a changed source at the head", () => {
    const base = plant(
      {
        [LEDGER]: ledger([row({ one: H1, two: H3 }), helperRow(HELPER)]),
        [HELPER]: `${REEXPORTS_SOURCE}export const edited = true;\n`,
        [SOURCE]: "export const sub = 2;\n",
      },
      {
        ...BASE,
        [TEST]: testText('import { makeJob } from "./a.test-helpers.js";'),
        [HELPER]: 'export * from "../src/other.js";\n',
        [OTHER_SOURCE]: "export const other = 1;\n",
        [LEDGER]: ledger([row({ one: H1, two: H2 }), helperRow(HELPER)]),
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${TWO} (rewrite): its test imports ${HELPER}, a changed test helper that imports ${SOURCE}, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses with no-record a rewrite whose test reaches the changed source only through a helper row the change adds", () => {
    const base = plant(
      {
        [LEDGER]: ledger([row({ one: H1, two: H3 }), helperRow(HELPER)]),
        [TEST]: testText('import { makeJob } from "./a.test-helpers.js";'),
        [HELPER]: REEXPORTS_SOURCE,
        [SOURCE]: "export const sub = 2;\n",
      },
      BASE
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (rewrite): no-record`)],
    });
  });

  it("refuses with no-record a deleted block whose test imports a helper row the change does not touch", () => {
    const base = plantHelperSuite(
      { [HELPER]: REEXPORTS_SOURCE },
      [helperRow(HELPER)],
      { [SOURCE]: null },
      [helperRow(HELPER)]
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it("refuses with no-record a deleted block whose test imports a deleted helper row that imports no changed source", () => {
    const base = plantHelperSuite(
      {
        [HELPER]: 'export * from "../src/other.js";\n',
        [OTHER_SOURCE]: "export const other = 1;\n",
      },
      [helperRow(HELPER)],
      { [HELPER]: null, [SOURCE]: null },
      []
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it("refuses with no-record a deleted block whose test reaches the deleted source only through a second deleted helper row", () => {
    const base = plantHelperSuite(
      { [HELPER]: 'export * from "./b.test-helpers.js";\n', [SECOND_HELPER]: REEXPORTS_SOURCE },
      [helperRow(HELPER), helperRow(SECOND_HELPER)],
      { [HELPER]: null, [SECOND_HELPER]: null, [SOURCE]: null },
      []
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });

  it("refuses with no-record a deleted block whose test imports a deleted test-shaped row that imports the deleted source", () => {
    const base = plantHelperSuite(
      {
        [TEST]: testText('import { makeJob } from "./b.test.js";'),
        [MIDDLE_TEST]: REEXPORTS_SOURCE,
      },
      [row({}, MIDDLE_TEST)],
      { [MIDDLE_TEST]: null, [SOURCE]: null },
      []
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });
});

describe("record-coverage-gate: the environment and the command", () => {
  it.each([[BASE_CONFIG], [ADMIN_CONFIG], [CLIENT_CONFIG]] as const)(
    "exits 3 when %s is not JSON",
    (file) => {
      const base = plant({ [file]: "{\n" }, { ...BASE, ...PORTAL_CONFIGS });
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 3,
        lines: [line(`${file} is not JSON: failing closed`)],
      });
    }
  );

  it("exits 3 when the base does not resolve to a commit", () => {
    plant(DELETED);
    expect(runGate({ root, baseRef: "no-such-ref" })).toEqual({
      exitCode: 3,
      lines: [line("the base no-such-ref does not resolve to a commit: failing closed")],
    });
  });

  it.each([
    ["the base ledger.json is missing", {}, { ...BASE, [LEDGER]: null }, "the base"],
    ["the head ledger.json is not JSON", { [LEDGER]: "{\n" }, BASE, "the head"],
    ["the head ledger.json has no files array", { [LEDGER]: "{}\n" }, BASE, "the head"],
  ] as const)("exits 3 when %s", (_label, head, baseTree, side) => {
    const base = plant(head, baseTree);
    const outcome = runGate({ root, baseRef: base });
    expect(outcome.exitCode).toBe(3);
    expect(outcome.lines).toEqual([
      expect.stringMatching(
        new RegExp(`^record-coverage-gate: ledger\\.json at ${side} .*: failing closed$`)
      ),
    ]);
  });

  it.each([[["extra"]], [["--summary"]], [["--summary", "a.md", "--summary", "b.md"]]] as const)(
    "exits 2 on the usage error %j",
    (argv) => {
      expect(main(argv)).toEqual({
        code: 2,
        stdout: "",
        stderr:
          "usage: node scripts/testing/record-coverage-gate.mjs [--summary <file>] [--retire-check]\n",
      });
    }
  );

  it("prints the lines and writes them to --summary as a Markdown table", () => {
    const base = plant(DELETED);
    const file = path.join(root, "summary.md");
    const result = main(["--summary", file], { root, env: { FITNESS_BASE_REF: base } });
    expect(result).toEqual({
      code: 1,
      stdout: `${summary(base, { r: 1 })}\n${line(`refused: ${TWO} (deletion): no-record`)}\n`,
      stderr: "",
    });
    expect(readFileSync(file, "utf8")).toBe(
      [
        "### Fitness #54: record coverage",
        "",
        summary(base, { r: 1 }).replace("record-coverage-gate: ", ""),
        "",
        "| Class | Block | Kind | Detail |",
        "| --- | --- | --- | --- |",
        `| refused | \`${TWO}\` | deletion | no-record |`,
        "",
      ].join("\n")
    );
  });
});

/** A tsconfig.base.json that maps `@pkg/*` into `pkg/src/`, and one that maps nothing. */
const MAPPED_CONFIG = `${JSON.stringify({ compilerOptions: { paths: { "@pkg/*": ["./pkg/src/*"] } } })}\n`;
const UNMAPPED_CONFIG = `${JSON.stringify({ compilerOptions: { paths: {} } })}\n`;
/** A test of `TEST` that imports `SOURCE` by the bare specifier `@pkg/sub`. */
const MAPPED_TEST = testText('import { sub } from "@pkg/sub";');

/**
 * Plants `TEST` holding `text` at the base, both its blocks in the ledger, with `base` beside it;
 * the head deletes block `two` and applies `head`.
 */
const plantDeletionIn = (text: string, head: Tree = {}, base: Tree = {}): string =>
  plant({ ...DELETED, ...head }, { ...BASE, [TEST]: text, ...base });

/**
 * Plants a rewrite of block `two` whose head text imports `SOURCE`, which the head changes, by
 * `@pkg/sub`, with `tsconfig.base.json` as `baseConfig` at the base and `headConfig` at the head.
 */
const plantMappedRewrite = (baseConfig: string | null, headConfig: string | null): string =>
  plant(
    {
      ...REWRITTEN,
      [TEST]: MAPPED_TEST,
      [SOURCE]: "export const sub = 2;\n",
      [BASE_CONFIG]: headConfig,
    },
    { ...BASE, [BASE_CONFIG]: baseConfig }
  );

describe("record-coverage-gate: the mappings of the side a block is read at", () => {
  it("lists as a behaviour change a deleted block whose test imported a deleted source through a mapping the pull request removes from tsconfig.base.json", () => {
    const base = plantDeletionIn(
      MAPPED_TEST,
      { [BASE_CONFIG]: UNMAPPED_CONFIG, [SOURCE]: null },
      { [BASE_CONFIG]: MAPPED_CONFIG }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${TWO} (deletion): its test imports ${SOURCE}, which this pull request changes`
        ),
      ],
    });
  });

  it.each([
    ["removes @/* from the portal's tsconfig.json", { [ADMIN_CONFIG]: UNMAPPED_CONFIG }],
    ["deletes the portal's tsconfig.json", { [ADMIN_CONFIG]: null }],
  ] as const)(
    "lists as a behaviour change a deleted block of a portal test that imported a deleted source by @/ when the pull request %s",
    (_label, config) => {
      const base = plantPortalSuite(ADMIN_TEST, { [ADMIN_SUBJECT]: null, ...config });
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 0,
        lines: [
          summary(base, { b: 1 }),
          line(
            `behaviour change: ${ADMIN_TEST}::two (deletion): its test imports ${ADMIN_SUBJECT}, which this pull request changes`
          ),
        ],
      });
    }
  );

  it.each([
    ["the config", {}],
    ["a mapping of the config", { [BASE_CONFIG]: UNMAPPED_CONFIG }],
  ] as const)(
    "refuses with no-record a deleted block whose test imports a changed source only through %s the pull request adds",
    (_label, baseConfig) => {
      const base = plantDeletionIn(
        MAPPED_TEST,
        { [BASE_CONFIG]: MAPPED_CONFIG, [SOURCE]: "export const sub = 2;\n" },
        baseConfig
      );
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 1,
        lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
      });
    }
  );

  it("lists as a behaviour change a rewrite whose head text imports a changed source through a mapping only the head holds", () => {
    const base = plantMappedRewrite(null, MAPPED_CONFIG);
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${TWO} (rewrite): its test imports ${SOURCE}, which this pull request changes`
        ),
      ],
    });
  });

  it("refuses with no-record a rewrite whose head text imports a changed source through a mapping only the base holds", () => {
    const base = plantMappedRewrite(MAPPED_CONFIG, UNMAPPED_CONFIG);
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (rewrite): no-record`)],
    });
  });

  it("lists as a behaviour change a deleted block whose test imports a deleted helper that imported a deleted source through a mapping the pull request removes", () => {
    const base = plantHelperSuite(
      { [HELPER]: 'export * from "@pkg/sub";\n', [BASE_CONFIG]: MAPPED_CONFIG },
      [helperRow(HELPER)],
      { [HELPER]: null, [SOURCE]: null, [BASE_CONFIG]: UNMAPPED_CONFIG },
      []
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 0,
      lines: [
        summary(base, { b: 1 }),
        line(
          `behaviour change: ${TWO} (deletion): its test imports ${HELPER}, a changed test helper that imports ${SOURCE}, which this pull request changes`
        ),
      ],
    });
  });

  it.each([[BASE_CONFIG], [ADMIN_CONFIG], [CLIENT_CONFIG]] as const)(
    "exits 3 when %s is not JSON at the base, naming the base",
    (file) => {
      const base = plant(
        { [file]: UNMAPPED_CONFIG },
        { ...BASE, ...PORTAL_CONFIGS, [file]: "{\n" }
      );
      expect(runGate({ root, baseRef: base })).toEqual({
        exitCode: 3,
        lines: [line(`${file} at the base (${base}) is not JSON: failing closed`)],
      });
    }
  );

  it("maps nothing at the base for a directory in tsconfig.base.json's place, so the deleted block is refused with no-record", () => {
    const inside = `${BASE_CONFIG}/paths.json`;
    const base = plantDeletionIn(
      MAPPED_TEST,
      { [inside]: null, [SOURCE]: null },
      { [inside]: MAPPED_CONFIG }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [summary(base, { r: 1 }), line(`refused: ${TWO} (deletion): no-record`)],
    });
  });
});

const H6 = "6".repeat(64);
const H7 = "7".repeat(64);
const H8 = "8".repeat(64);
const HA = "a".repeat(64);
const HB = "b".repeat(64);
/** A test outside every scratch repository. */
const outsideTest = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "record-coverage-outside-"));
  scratch.push(dir);
  const file = path.join(dir, "outside.test.ts");
  writeFileSync(file, ordinaryTestText());
  return file;
};

describe("record-coverage-gate: the order of its list", () => {
  it("lists every class in its order", () => {
    const [moved, again, quarantined, live, behaviour, refused] = [
      "pkg/tests/moved.test.ts",
      "pkg/tests/again.test.ts",
      "pkg/tests/quarantined-too.test.ts",
      "pkg/tests/live-too.test.ts",
      "pkg/tests/behaviour.test.ts",
      "pkg/tests/refused.test.ts",
    ] as const;
    const base = plant(
      {
        [LEDGER]: ledger([row({ one: H1 }), row({ again: H6 }, again)]),
        [SOURCE]: "export const sub = 2;\n",
      },
      {
        ...BASE,
        [behaviour]: testText('import { sub } from "../src/sub.js";'),
        [refused]: ordinaryTestText(),
        [LEDGER]: ledger([
          row({ one: H1 }),
          row({ moved: H6 }, moved),
          row({ quarantined: H7 }, quarantined, []),
          row({ live: H8 }, live, [LIVE_TIER]),
          row({ behaviour: HA }, behaviour),
          row({ refused: HB }, refused),
        ]),
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 1,
      lines: [
        summary(base, { m: 1, l: 1, q: 1, b: 1, r: 1 }),
        line(`refused: ${refused}::refused (deletion): no-record`),
        line(
          `behaviour change: ${behaviour}::behaviour (deletion): its test imports ${SOURCE}, which this pull request changes`
        ),
        line(
          `live: ${live}::live (deletion): counted, not refused: a live-tier test needs a running API, which mutation-diff does not start`
        ),
        line(
          `no-collector: ${quarantined}::quarantined (deletion): counted, not refused: no collector runs it, so mutation-diff cannot`
        ),
        line(`moved: ${moved}::moved (deletion): its bodyHash reappears as ${again}::again`),
      ],
    });
  });
});

/** A path of the tree and the target its symbolic link points to. */
type Links = Readonly<Record<string, string>>;

/** Makes each path of `links` a symbolic link to its target, in place of whatever stood there. */
const linkTree = (links: Links): void => {
  for (const [file, target] of Object.entries(links)) {
    const full = path.join(root, file);
    rmSync(full, { recursive: true, force: true });
    mkdirSync(path.dirname(full), { recursive: true });
    symlinkSync(target, full);
  }
};

/**
 * Plants one commit per side, the base first: each side's tree is written over the last, a path
 * it names replacing a link that stood there, then its links are made. Returns the base commit.
 */
const plantLinked = (sides: readonly { tree: Tree; links: Links }[]): string => {
  root = mkdtempSync(path.join(tmpdir(), "record-coverage-"));
  scratch.push(root);
  const setup = [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "suite@example.invalid"],
    ["config", "user.name", "suite"],
  ];
  for (const args of setup) git(...args);
  const commits = sides.map(({ tree, links }, index) => {
    for (const file of Object.keys(tree)) rmSync(path.join(root, file), { force: true });
    writeTree(tree);
    linkTree(links);
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "-m", `side ${index}`);
    return git("rev-parse", "HEAD").trim();
  });
  return commits[0] ?? "";
};

/** A directory outside every scratch repository, holding `files`. */
const outsideDir = (files: Readonly<Record<string, string>>): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "record-coverage-outside-"));
  scratch.push(dir);
  for (const [file, content] of Object.entries(files)) writeFileSync(path.join(dir, file), content);
  return dir;
};

describe("record-coverage-gate: a file it reads that is a link, a directory or out of the root", () => {
  it("exits 3 when a deleted block's test is a symbolic link at the base", () => {
    const base = plantLinked([
      {
        tree: { ...BASE, [TEST]: null, "pkg/tests/real.test.ts": ordinaryTestText() },
        links: { [TEST]: "real.test.ts" },
      },
      { tree: DELETED, links: {} },
    ]);
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${TEST} at the base (${base}) is not a regular file: failing closed`)],
    });
  });

  it("exits 3 when a deleted block's test is a directory at the base", () => {
    const directory = "pkg/tests/directory.test.ts";
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1, two: H2 })]) },
      {
        ...BASE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }), row({ gone: H9 }, directory)]),
        [`${directory}/inner.ts`]: ordinaryTestText(),
      }
    );
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${directory} at the base (${base}) is not a regular file: failing closed`)],
    });
  });

  it("exits 3 when tsconfig.base.json is a link in the working tree", () => {
    const base = plant({}, { ...BASE, "pkg/config.json": MAPPED_CONFIG });
    symlinkSync("pkg/config.json", path.join(root, BASE_CONFIG));
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${BASE_CONFIG} is a link: failing closed`)],
    });
  });

  it("exits 3 when a portal's tsconfig.json resolves out of the root in the working tree", () => {
    const base = plant({}, BASE);
    mkdirSync(path.join(root, "apps"), { recursive: true });
    symlinkSync(outsideDir({ "tsconfig.json": PORTAL_CONFIG }), path.join(root, "apps/admin"));
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${ADMIN_CONFIG} leaves the root: failing closed`)],
    });
  });

  it("exits 3 when tsconfig.base.json is a link at the base", () => {
    const base = plantLinked([
      {
        tree: { ...BASE, "pkg/config.json": MAPPED_CONFIG },
        links: { [BASE_CONFIG]: "pkg/config.json" },
      },
      { tree: { [BASE_CONFIG]: UNMAPPED_CONFIG }, links: {} },
    ]);
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${BASE_CONFIG} at the base (${base}) is a link: failing closed`)],
    });
  });

  it("exits 3 without --retire-check when a rewritten block's head path climbs out of the root", () => {
    const outside = outsideDir({ "x.test.ts": MAPPED_TEST });
    const file = path.posix.join("..", path.basename(outside), "x.test.ts");
    const base = plant({ [LEDGER]: ledger([{ ...row({ one: H1, two: H3 }), path: file }]) });
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${file} leaves the root: failing closed`)],
    });
  });

  it("exits 3 without --retire-check when a rewritten block's test is a link out of the root", () => {
    const base = plant(REWRITTEN);
    rmSync(path.join(root, TEST));
    symlinkSync(outsideTest(), path.join(root, TEST));
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${TEST} leaves the root: failing closed`)],
    });
  });

  it("exits 3 when a changed helper that a rewritten block's test imports is a link out of the root", () => {
    const base = plant(
      { [LEDGER]: ledger([row({ one: H1, two: H3 }), helperRow(HELPER)]) },
      {
        ...BASE,
        [TEST]: testText('import { makeJob } from "./a.test-helpers.js";'),
        [HELPER]: REEXPORTS_SOURCE,
        [LEDGER]: ledger([row({ one: H1, two: H2 }), helperRow(HELPER)]),
      }
    );
    rmSync(path.join(root, HELPER));
    symlinkSync(outsideTest(), path.join(root, HELPER));
    expect(runGate({ root, baseRef: base })).toEqual({
      exitCode: 3,
      lines: [line(`${HELPER} leaves the root: failing closed`)],
    });
  });
});
