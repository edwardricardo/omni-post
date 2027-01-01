/**
 * @file verifiedSecretsGate.test.ts
 * @description Pins `scripts/testing/verified-secrets-gate.mjs`, the scan for credentials that still
 *   work, of the whole history and of the commits of a pull request: which answers of TruffleHog are
 *   clean, a finding or an incomplete scan, what a known finding covers and when it is idle, the lines
 *   a merge wrote itself, the comment that asks the scanner to pass over a line, what a
 *   public log and a public issue may say, and the one issue it keeps. What it reads of a merge and
 *   of a comment is proved over a repository real `git` builds. In every other case `git`,
 *   `trufflehog` and `gh` are doubles handed to the gate; the last cases run the script as a
 *   process whose `PATH` is one scratch directory with stand-ins for `git` and `trufflehog`, so no
 *   case scans anything or reaches the network.
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/** What a finished command leaves the gate. */
interface Answer {
  readonly status: number | null;
  readonly stdout: string;
  readonly end: string;
}

/** One command the gate ran. */
interface Call {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly input?: string;
}

const SCRIPT = path.join(
  findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url))),
  "scripts/testing/verified-secrets-gate.mjs"
);
/** A place of the history whose finding is known to be no credential. */
interface KnownFinding {
  readonly commit: string;
  readonly file: string;
  readonly line: number;
}

/** What the suite reads of the gate. */
interface GateModule {
  readonly EXIT: Readonly<Record<"CLEAN" | "FOUND" | "USAGE" | "INCOMPLETE", number>>;
  readonly KNOWN_UNCHECKED: readonly KnownFinding[];
  readonly LABEL: { readonly name: string };
  readonly SCAN: readonly string[];
  readonly SCAN_INPUT: readonly string[];
  readonly TITLE: string;
  readonly pointsNowherePublic: (raw: unknown) => boolean;
  readonly runCommand: (
    command: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
    options?: { readonly limit?: number; readonly input?: string }
  ) => Answer;
  readonly runGate: (input: {
    readonly argv: readonly string[];
    readonly run: (
      command: string,
      args: readonly string[],
      env: NodeJS.ProcessEnv,
      options?: { readonly input?: string }
    ) => Answer;
    readonly gh: (args: readonly string[]) => string;
    readonly env: NodeJS.ProcessEnv;
    readonly now: number;
    readonly known?: readonly KnownFinding[];
  }) => { readonly exitCode: number; readonly lines: readonly string[] };
}

const {
  EXIT,
  KNOWN_UNCHECKED,
  LABEL,
  SCAN,
  SCAN_INPUT,
  TITLE,
  pointsNowherePublic,
  runCommand,
  runGate,
} = (await import(SCRIPT)) as GateModule;

const SECRET_FILE = "apps/api/src/leaked.ts";
const NOW = Date.UTC(2026, 11, 30, 3, 0, 0);

/** Two commits of a pull request, and one of the history it starts from. */
const FIRST = "a".repeat(40);
const SECOND = "b".repeat(40);
const OLDER = "c".repeat(40);
const BASE = "d".repeat(40);

/** What TruffleHog adds to a finding whose provider it could not ask. */
const UNANSWERED = { Verified: false, VerificationError: "no such host" };

/**
 * A URL that carries a password, as a scanner reads one. It is put together when the suite runs:
 * written whole, each would be a finding of the very scan this suite is about.
 */
const makeUrl = (rest: string, scheme = "postgres"): string =>
  `${scheme}:${"/".repeat(2)}u:p@${rest}`;

/** Where a finding is, as TruffleHog says it for a Git source. */
const at = ({ commit, file, line }: KnownFinding) => ({
  SourceMetadata: { Data: { Git: { commit, file, line } } },
});

/** A report line as TruffleHog prints one with `--json`. */
const makeFinding = (overrides: Record<string, unknown> = {}): string =>
  `${JSON.stringify({ DetectorName: "Stripe", Verified: true, Raw: "the-value", ...at({ commit: FIRST, file: SECRET_FILE, line: 1 }), ...overrides })}\n`;

const makeAnswer = (overrides: Partial<Answer> = {}): Answer => ({
  status: 0,
  stdout: "",
  end: `exit ${String(overrides.status ?? 0)}`,
  ...overrides,
});

describe("verified-secrets gate", () => {
  let calls: Call[];
  let ghCalls: string[][];

  beforeEach(() => {
    calls = [];
    ghCalls = [];
  });

  /**
   * Runs the gate with the planned answers; `issues` is what the label's listings return, and a
   * null `known` leaves the gate its own list.
   */
  const run = ({
    scan = makeAnswer(),
    shallow = makeAnswer({ stdout: "false\n" }),
    commits = makeAnswer({ stdout: `${SECOND}\n${FIRST}\n` }),
    marked = makeAnswer(),
    merges = makeAnswer(),
    mergeScan = makeAnswer(),
    blob = makeAnswer(),
    argv = [] as string[],
    issues = "[]",
    known = [] as readonly KnownFinding[] | null,
  } = {}) =>
    runGate({
      argv,
      run: (command, args, env, { input } = {}) => {
        calls.push({ command, args, env, ...(input !== undefined && { input }) });
        if (command !== "git") return input === undefined ? scan : mergeScan;
        if (args[0] === "rev-list") return commits;
        if (args[0] === "log") return args.includes("--merges") ? merges : marked;
        if (args[0] === "cat-file") return blob;
        return shallow;
      },
      gh: (args) => {
        ghCalls.push([...args]);
        return issues;
      },
      env: { PATH: "/bin", GH_TOKEN: "token-a", GITHUB_TOKEN: "token-b" },
      now: NOW,
      ...(known !== null && { known }),
    });

  it("exits 0 when the scan covers the history and reports nothing", () => {
    const { exitCode, lines } = run();

    expect(exitCode).toBe(EXIT.CLEAN);
    expect(lines).toEqual([
      "verified-secrets: the whole history was read and holds no working credential (set aside: 0 URL(s) to a host with no public address, 0 known finding(s)).",
    ]);
  });

  it("exits 1 with the count of findings when a credential still works", () => {
    const { exitCode, lines } = run({
      scan: makeAnswer({ status: 183, stdout: makeFinding() + makeFinding() }),
    });

    expect(exitCode).toBe(EXIT.FOUND);
    expect(lines[0]).toMatch(/^::error title=.*::2 finding\(s\)\./);
  });

  it("prints no file, detector or value of a finding", () => {
    const { lines } = run({ scan: makeAnswer({ status: 183, stdout: makeFinding() }) });

    expect(lines.join("\n")).not.toMatch(/leaked|Stripe|the-value/);
  });

  it.each([
    ["the exit is another error", makeAnswer({ status: 1 })],
    ["a signal ended it or it never started", makeAnswer({ status: null })],
    ["it exits 183 with an empty report", makeAnswer({ status: 183 })],
    ["a line of the report is not JSON", makeAnswer({ status: 183, stdout: "not json\n" })],
    ["a line of the report is not a finding", makeAnswer({ status: 183, stdout: "{}\n" })],
    [
      "it exits 0 with a report that is not empty",
      makeAnswer({ stdout: makeFinding({ ...UNANSWERED, Raw: makeUrl("db:5432/a") }) }),
    ],
  ])("exits 3 when %s", (_reason, scan) => {
    const { exitCode, lines } = run({ scan });

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(lines[0]).toContain(`TruffleHog did not finish reading the history (${scan.end})`);
  });

  it("exits 3 with the count of the findings no provider confirmed or refused", () => {
    const { exitCode, lines } = run({
      scan: makeAnswer({ status: 183, stdout: makeFinding(UNANSWERED) }),
    });

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(lines[0]).toContain("1 finding(s) could not be checked with their provider");
    expect(lines.join("\n")).not.toMatch(/leaked|Stripe|the-value/);
  });

  it("exits 0 and counts an unchecked URL whose host has no public address", () => {
    const { exitCode, lines } = run({
      scan: makeAnswer({
        status: 183,
        stdout: makeFinding({ ...UNANSWERED, Raw: makeUrl("host:5432/db", "postgresql") }),
      }),
    });

    expect(exitCode).toBe(EXIT.CLEAN);
    expect(lines[0]).toContain("set aside: 1 URL(s) to a host with no public address,");
  });

  it("exits 0 when the provider refused the credential", () => {
    const { exitCode } = run({
      scan: makeAnswer({ status: 183, stdout: makeFinding({ Verified: false }) }),
    });

    expect(exitCode).toBe(EXIT.CLEAN);
  });

  describe("with a known finding", () => {
    const KNOWN = { commit: OLDER, file: "a/suite.test.ts", line: 166 };

    it("exits 0 and counts it while nobody can check it", () => {
      const { exitCode, lines } = run({
        known: [KNOWN],
        scan: makeAnswer({ status: 183, stdout: makeFinding({ ...UNANSWERED, ...at(KNOWN) }) }),
      });

      expect(exitCode).toBe(EXIT.CLEAN);
      expect(lines[0]).toContain("1 known finding(s)");
    });

    it("exits 1 when the credential there works", () => {
      const { exitCode } = run({
        known: [KNOWN],
        scan: makeAnswer({ status: 183, stdout: makeFinding(at(KNOWN)) }),
      });

      expect(exitCode).toBe(EXIT.FOUND);
    });

    it.each([
      ["commit", { ...KNOWN, commit: FIRST }],
      ["file", { ...KNOWN, file: "another/suite.test.ts" }],
      ["line", { ...KNOWN, line: 167 }],
    ])("exits 3 for one like it in another %s", (_part, place) => {
      const { exitCode, lines } = run({
        known: [KNOWN],
        scan: makeAnswer({
          status: 183,
          stdout:
            makeFinding({ ...UNANSWERED, ...at(KNOWN) }) +
            makeFinding({ ...UNANSWERED, ...at(place) }),
        }),
      });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
      expect(lines[0]).toContain("1 finding(s) could not be checked with their provider");
    });

    it("exits 3 when the scan does not come across it", () => {
      const { exitCode, lines } = run({ known: [KNOWN] });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
      expect(lines[0]).toContain("1 known finding(s) did not appear");
    });

    it("exits 0 when its provider answered and refused it", () => {
      const { exitCode } = run({
        known: [KNOWN],
        scan: makeAnswer({
          status: 183,
          stdout: makeFinding({ Verified: false, ...at(KNOWN) }),
        }),
      });

      expect(exitCode).toBe(EXIT.CLEAN);
    });

    it("reads its own list, of whole commit ids, when it is given none", () => {
      const { exitCode } = run({ known: null });

      expect(KNOWN_UNCHECKED.map(({ commit }) => commit)).toEqual(
        KNOWN_UNCHECKED.map(() => expect.stringMatching(/^[0-9a-f]{40}$/))
      );
      expect(exitCode).toBe(KNOWN_UNCHECKED.length === 0 ? EXIT.CLEAN : EXIT.INCOMPLETE);
    });
  });

  describe("over the commits of a pull request", () => {
    const argv = ["--since", BASE];

    it("exits 0 and says how many commits it judged", () => {
      const { exitCode, lines } = run({ argv });

      expect(exitCode).toBe(EXIT.CLEAN);
      expect(lines[0]).toContain("each of the 2 commit(s) since the base was read");
      expect(calls.map(({ command, args }) => `${command} ${String(args[0])}`)).toEqual([
        "git rev-parse",
        "git rev-list",
        "git log",
        "git log",
        "trufflehog git",
      ]);
      expect(calls.filter(({ args }) => args[0] === "log").map(({ args }) => args.at(-1))).toEqual([
        `${BASE}..HEAD`,
        `${BASE}..HEAD`,
      ]);
      expect(calls.at(-1)?.args).toEqual(SCAN);
    });

    it.each([
      ["a credential that works", {}, EXIT.FOUND],
      ["one nobody could check", UNANSWERED, EXIT.INCOMPLETE],
    ])("is red on %s in any of them", (_what, finding, expected) => {
      const exits = [FIRST, SECOND].map(
        (commit) =>
          run({
            argv,
            scan: makeAnswer({
              status: 183,
              stdout: makeFinding({ ...finding, ...at({ commit, file: SECRET_FILE, line: 1 }) }),
            }),
          }).exitCode
      );

      expect(exits).toEqual([expected, expected]);
    });

    it.each([
      ["works", {}],
      ["nobody could check", UNANSWERED],
    ])("leaves to the nightly scan a finding of the base that %s", (_what, finding) => {
      const { exitCode } = run({
        argv,
        scan: makeAnswer({
          status: 183,
          stdout: makeFinding({ ...finding, ...at({ commit: OLDER, file: SECRET_FILE, line: 1 }) }),
        }),
      });

      expect(exitCode).toBe(EXIT.CLEAN);
    });

    it("judges a finding that names no commit", () => {
      const { exitCode } = run({
        argv,
        scan: makeAnswer({ status: 183, stdout: makeFinding({ SourceMetadata: {} }) }),
      });

      expect(exitCode).toBe(EXIT.FOUND);
    });

    it("exits 3 when a known finding of the base does not appear, since the scan read less", () => {
      const { exitCode } = run({ argv, known: [{ commit: OLDER, file: "a.ts", line: 1 }] });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
    });

    it("exits 0 when the known findings are in the base, where the scan comes across them", () => {
      const place = { commit: OLDER, file: "a.ts", line: 1 };
      const { exitCode } = run({
        argv,
        known: [place],
        scan: makeAnswer({ status: 183, stdout: makeFinding({ ...UNANSWERED, ...at(place) }) }),
      });

      expect(exitCode).toBe(EXIT.CLEAN);
    });

    it("keeps no issue, whatever it finds", () => {
      run({ argv, scan: makeAnswer({ status: 183, stdout: makeFinding() }) });

      expect(ghCalls).toEqual([]);
    });

    it.each([
      ["git cannot list them", makeAnswer({ status: 128 })],
      ["git fails midway", makeAnswer({ status: 128, stdout: `${FIRST}\n` })],
      ["there is none", makeAnswer({ stdout: "\n" })],
    ])("exits 3 without a scan when %s", (_reason, commits) => {
      const { exitCode, lines } = run({ argv, commits });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
      expect(lines[0]).toContain("The commits to judge are unknown");
      expect(calls.some(({ command }) => command === "trufflehog")).toBe(false);
    });
  });

  describe.each([
    ["the whole history", []],
    ["a pull request", ["--since", BASE]],
  ])("over what a merge wrote itself, in %s", (_scope, argv) => {
    /** A merge as `git log --cc` prints one: one line of each parent and two of its own. */
    const merge = makeAnswer({
      stdout: [
        "diff --cc a.ts",
        "--- a/a.ts",
        "+++ b/a.ts",
        "@@@ -1,2 -1,2 +1,4 @@@",
        "- of the first",
        " -of the second",
        "++resolved by hand",
        "+ kept from one",
        "++and this",
        "",
      ].join("\n"),
    });

    it("hands the scanner the merge's own lines and no line of a parent", () => {
      const { exitCode } = run({ argv, merges: merge });

      const handed = calls.at(-1);
      expect(exitCode).toBe(EXIT.CLEAN);
      expect(handed).toMatchObject({ command: "trufflehog", args: SCAN_INPUT });
      expect(handed?.input?.split("\n")).toEqual(
        expect.arrayContaining(["resolved by hand", "and this"])
      );
      expect(handed?.input).not.toMatch(/of the first|of the second|kept from one/);
    });

    it.each([
      ["a credential that works", makeFinding({ SourceMetadata: {} }), EXIT.FOUND],
      [
        "one nobody could check",
        makeFinding({ ...UNANSWERED, SourceMetadata: {} }),
        EXIT.INCOMPLETE,
      ],
    ])("is red on %s in them", (_what, stdout, expected) => {
      const { exitCode, lines } = run({
        argv,
        merges: merge,
        mergeScan: makeAnswer({ status: 183, stdout }),
      });

      expect(exitCode).toBe(expected);
      expect(lines[0]).toContain("1 finding(s)");
    });

    it("exits 3 when their scan does not finish", () => {
      const { exitCode } = run({ argv, merges: merge, mergeScan: makeAnswer({ status: 1 }) });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
    });

    it("exits 3 when git cannot hand over a file of a merge it does not print", () => {
      const { exitCode } = run({
        argv,
        merges: makeAnswer({
          stdout: `\0${FIRST}\ndiff --cc a.bin\nindex 1,2..3\nBinary files differ\n`,
        }),
        blob: makeAnswer({ status: 128 }),
      });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
    });

    it("exits 3 when git cannot print the merges", () => {
      const { exitCode } = run({ argv, merges: makeAnswer({ status: 128 }) });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
    });
  });

  describe("with a comment that asks the scanner to pass over a line", () => {
    const COMMENT = ["trufflehog", "ignore"].join(":");

    it("asks git for the commits that carry one", () => {
      run();

      expect(calls.find(({ args }) => args.some((arg) => arg === `-G${COMMENT}`))).toMatchObject({
        command: "git",
      });
    });

    it("exits 3 and counts the commits that carry one", () => {
      const { exitCode, lines } = run({
        marked: makeAnswer({ stdout: `${FIRST}\n${SECOND}\n` }),
      });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
      expect(lines[0]).toContain("2 commit(s) ask the scanner to pass over a line");
    });

    it("exits 3 when a merge wrote it", () => {
      const { exitCode, lines } = run({
        merges: makeAnswer({ stdout: `++const a = 1; // ${COMMENT.toUpperCase()}\n` }),
      });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
      expect(lines[0]).toContain("1 commit(s) ask the scanner to pass over a line");
    });

    it("exits 3 when git cannot look for it", () => {
      const { exitCode } = run({ marked: makeAnswer({ status: 128 }) });

      expect(exitCode).toBe(EXIT.INCOMPLETE);
    });

    it("exits 1 when a credential works beside it", () => {
      const { exitCode } = run({
        marked: makeAnswer({ stdout: `${FIRST}\n` }),
        scan: makeAnswer({ status: 183, stdout: makeFinding() }),
      });

      expect(exitCode).toBe(EXIT.FOUND);
    });
  });

  it("exits 1 for a credential that works, whatever its host", () => {
    const { exitCode } = run({
      scan: makeAnswer({
        status: 183,
        stdout: makeFinding({ Raw: makeUrl("host:5432/db", "postgresql") }),
      }),
    });

    expect(exitCode).toBe(EXIT.FOUND);
  });

  it.each([
    [makeUrl("db:5432/a", "postgresql"), true],
    [makeUrl("host.test/a", "https"), true],
    [makeUrl("db.example.com:5432/a"), true],
    [makeUrl("db.internal:5432/a"), true],
    [makeUrl("db.supabase.co:5432/a"), false],
    [makeUrl("notexample.com:5432/a"), false],
    [makeUrl("203.0.113.7:5432/a"), false],
    [makeUrl("3405803783:5432/a"), false],
    [makeUrl("[2001:db8::7]:5432/a"), false],
    [makeUrl("cluster.supabase.co,db.internal/a", "mongodb"), false],
    [makeUrl("cluster.supabase.co,db.example.com/a", "mongodb"), false],
    [makeUrl("supabase.co%2Fa.test", "foo"), false],
    [makeUrl("db:5432/a?host=db.supabase.co"), false],
    ["the-value", false],
    [undefined, false],
  ])("reads the host of %s as without a public address: %s", (raw, expected) => {
    expect(pointsNowherePublic(raw)).toBe(expected);
  });

  it("exits 1 when a scan that failed midway had already reported a finding", () => {
    const { exitCode } = run({
      scan: makeAnswer({ status: 1, stdout: `not json\n${makeFinding()}` }),
    });

    expect(exitCode).toBe(EXIT.FOUND);
  });

  it.each([
    ["is shallow", makeAnswer({ stdout: "true\n" })],
    ["cannot be read", makeAnswer({ status: 128, stdout: "" })],
  ])("exits 3 without a scan when the checkout %s", (_reason, shallow) => {
    const { exitCode } = run({ shallow });

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(calls.map(({ command }) => command)).toEqual(["git"]);
  });

  it("asks TruffleHog to fail on findings and on scan errors, and never to update itself", () => {
    run();

    expect(calls.at(-1)).toMatchObject({ command: "trufflehog", args: SCAN });
    expect(SCAN).toEqual([
      "git",
      "file://.",
      "--results=verified,unknown,unverified",
      "--json",
      "--fail",
      "--fail-on-scan-errors",
      "--no-update",
    ]);
  });

  it("keeps the GitHub token out of the scan's environment", () => {
    run();

    expect(calls.length).toBeGreaterThan(1);
    expect(calls.map(({ env }) => env)).toEqual(calls.map(() => ({ PATH: "/bin" })));
  });

  it.each([
    ["an argument it does not know", ["--quiet"]],
    ["a base that is no commit id", ["--since", "main"]],
    ["a base that is missing", ["--since"]],
    ["the issue of the nightly scan asked for a pull request", ["--since", BASE, "--remind"]],
  ])("exits 2 and runs nothing on %s", (_what, argv) => {
    const { exitCode } = run({ argv });

    expect(exitCode).toBe(EXIT.USAGE);
    expect(calls).toEqual([]);
  });

  it("calls no GitHub without --remind", () => {
    run({ scan: makeAnswer({ status: 183, stdout: makeFinding() }) });

    expect(ghCalls).toEqual([]);
  });

  it("opens the issue on a red scan, with nothing the scan read", () => {
    const { exitCode, lines } = run({
      argv: ["--remind"],
      scan: makeAnswer({ status: 183, stdout: makeFinding() }),
    });

    const created = ghCalls.find((args) => args[0] === "issue" && args[1] === "create");
    expect(created).toEqual(expect.arrayContaining(["--title", TITLE, "--label", LABEL.name]));
    expect(created?.join("\n")).not.toMatch(/leaked|Stripe|the-value/);
    expect(lines).toContain(`open: ${TITLE}`);
    expect(exitCode).toBe(EXIT.FOUND);
  });

  it("opens the issue, and closes none, on an incomplete scan", () => {
    const { exitCode } = run({ argv: ["--remind"], scan: makeAnswer({ status: 1 }) });

    expect(ghCalls.some((args) => args[0] === "issue" && args[1] === "create")).toBe(true);
    expect(ghCalls.some((args) => args[1] === "close")).toBe(false);
    expect(exitCode).toBe(EXIT.INCOMPLETE);
  });

  it("closes its own issue, and no other of the label, on a clean scan", () => {
    const { exitCode } = run({
      argv: ["--remind"],
      issues: JSON.stringify([
        { number: 7, title: TITLE },
        { number: 8, title: "Another issue" },
      ]),
    });

    expect(ghCalls.filter((args) => args[1] === "close")).toEqual([
      ["issue", "close", "7", "--comment", "Clean on 2026-12-30."],
    ]);
    expect(exitCode).toBe(EXIT.CLEAN);
  });

  it.each([
    ["3 on a clean scan", makeAnswer(), EXIT.INCOMPLETE],
    ["1 on a finding", makeAnswer({ status: 183, stdout: makeFinding() }), EXIT.FOUND],
  ])("exits %s when the issue cannot be kept", (_exit, scan, expected) => {
    const { exitCode, lines } = run({ argv: ["--remind"], scan, issues: "not json" });

    expect(exitCode).toBe(expected);
    expect(lines.at(-1)).toMatch(/^::error title=The secret scan's issue was not kept::/);
  });
});

describe("verified-secrets gate, over a real repository", () => {
  const COMMENT = ["TruffleHog", "Ignore"].join(":");
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "verified-secrets-repository-"));
    git("init", "--quiet", "--initial-branch=main");
    commit({ "a.txt": "base\n" }, "base");
    git("switch", "--quiet", "--create", "side");
    commit({ "a.txt": "theirs\n" }, "theirs");
    git("switch", "--quiet", "main");
    commit({ "a.txt": "ours\n" }, "ours");
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** Runs real git in the repository, which reads no configuration but its own. */
  function git(...args: string[]): string {
    const { status, stdout, stderr } = spawnSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        PATH: process.env.PATH,
        HOME: root,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "a",
        GIT_AUTHOR_EMAIL: "a@example.test",
        GIT_COMMITTER_NAME: "a",
        GIT_COMMITTER_EMAIL: "a@example.test",
      },
    });
    // A merge that stops at a conflict exits 1, which is what a case asks for.
    if (status !== 0 && !(args[0] === "merge" && status === 1)) throw new Error(stderr);
    return stdout.trim();
  }

  function commit(files: Record<string, string>, message: string): void {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(root, name), text);
    git("add", "--all");
    git("commit", "--quiet", "--no-verify", "--message", message);
  }

  /** Merges `side`, resolving its conflict with these files. */
  function mergeWith(files: Record<string, string>): void {
    git("merge", "--quiet", "--no-commit", "side");
    commit({ "a.txt": "ours\n", ...files }, "merge");
  }

  /** Runs the gate with real git and a scanner that finds nothing, and keeps what it was handed. */
  function gate(argv: readonly string[] = []) {
    const handed: string[] = [];
    const result = runGate({
      argv,
      run: (command, args, env, options) => {
        if (command === "git") return runCommand("git", ["-C", root, ...args], env, options);
        if (options?.input !== undefined) handed.push(options.input);
        return makeAnswer();
      },
      gh: () => "[]",
      env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: "1" },
      now: NOW,
      known: [],
    });
    return { ...result, handed: handed.join("\n") };
  }

  it("hands the scanner nothing for a merge that took each line from a parent", () => {
    mergeWith({});

    expect(gate()).toMatchObject({ exitCode: EXIT.CLEAN, handed: "" });
  });

  it.each([
    ["a conflict resolved by hand", { "a.txt": "written by the merge\n" }],
    ["a new file", { "new.txt": "written by the merge\n" }],
    [
      "a file an attribute keeps git from printing",
      { ".gitattributes": "new.txt -diff\n", "new.txt": "written by the merge\n" },
    ],
    ["a file with a zero byte", { "new.dat": "\0\nwritten by the merge\n" }],
    [
      "a text in two bytes a letter",
      { "new.txt": "w\0r\0i\0t\0t\0e\0n\0 \0b\0y\0 \0t\0h\0e\0 \0m\0e\0r\0g\0e\0" },
    ],
    [
      "a file whose name git quotes",
      { ".gitattributes": "*.q -diff\n", 'a "\u00e9"\t.q': "written by the merge\n" },
    ],
  ])("hands the scanner what a merge wrote in %s", (_what, files) => {
    mergeWith(files);

    expect(gate().handed).toContain("written by the merge");
  });

  it("reads on past a file of both parents that a merge deleted", () => {
    const unprinted = { ".gitattributes": "b.dat -diff\n" };
    git("switch", "--quiet", "side");
    commit({ ...unprinted, "b.dat": "1\n" }, "theirs again");
    git("switch", "--quiet", "main");
    commit({ ...unprinted, "b.dat": "2\n" }, "ours again");
    git("merge", "--quiet", "--no-commit", "side");
    rmSync(path.join(root, "b.dat"));
    commit({ "a.txt": "ours\n" }, "merge");

    expect(gate().exitCode).toBe(EXIT.CLEAN);
  });

  it("reads each file git does not print of a merge that is not the last commit", () => {
    const unprinted = { ".gitattributes": "*.dat -diff\n" };
    git("switch", "--quiet", "side");
    commit({ ...unprinted, "a.dat": "1\n" }, "theirs again");
    git("switch", "--quiet", "main");
    commit({ ...unprinted, "a.dat": "2\n" }, "ours again");
    git("merge", "--quiet", "--no-commit", "side");
    rmSync(path.join(root, "a.dat"));
    commit({ "a.txt": "ours\n", "b.dat": "the first\n", "c.dat": "the second\n" }, "merge");
    git("rm", "--quiet", "b.dat", "c.dat");
    commit({ "a.txt": "later\n" }, "after the merge");

    const { exitCode, handed } = gate();

    expect(exitCode).toBe(EXIT.CLEAN);
    expect(handed).toContain("the first");
    expect(handed).toContain("the second");
  });

  it("judges the merges of a pull request alone", () => {
    mergeWith({ "new.txt": "written by the merge\n" });
    const base = git("rev-parse", "HEAD");
    commit({ "c.txt": "c\n" }, "after");

    expect(gate(["--since", base])).toMatchObject({ exitCode: EXIT.CLEAN, handed: "" });
  });

  it.each([
    ["a text file", {}],
    ["a file git does not print", { ".gitattributes": "c.txt -diff\n" }],
  ])("finds the comment in any case, in %s", (_what, files) => {
    commit({ ...files, "c.txt": `secret // ${COMMENT}\n` }, "marked");

    const { exitCode, lines } = gate();

    expect(exitCode).toBe(EXIT.INCOMPLETE);
    expect(lines[0]).toContain("1 commit(s) ask the scanner to pass over a line");
  });
});

describe("verified-secrets gate, as a process", () => {
  let bin: string;

  beforeEach(() => {
    bin = mkdtempSync(path.join(tmpdir(), "verified-secrets-"));
  });
  afterEach(() => {
    rmSync(bin, { recursive: true, force: true });
  });

  /** Writes a stand-in command that prints on both streams and exits as planned. */
  const standIn = (name: string, { status, stdout }: { status: number; stdout: string }) => {
    writeFileSync(
      path.join(bin, name),
      `#!/bin/sh\nprintf '%s' '${stdout}'\necho "${SECRET_FILE}" >&2\nexit ${String(status)}\n`,
      { mode: 0o755 }
    );
  };
  const start = () =>
    spawnSync(process.execPath, [SCRIPT], { encoding: "utf8", env: { PATH: bin }, cwd: bin });

  it("exits 1 and prints on neither stream what TruffleHog said", () => {
    standIn("git", { status: 0, stdout: "false" });
    standIn("trufflehog", { status: 183, stdout: makeFinding() });

    const { status, stdout, stderr } = start();

    expect(status).toBe(EXIT.FOUND);
    expect(stdout).toContain("1 finding(s)");
    expect(stdout + stderr).not.toMatch(/leaked|Stripe|the-value/);
  });

  it("exits 3 when there is no TruffleHog to start", () => {
    standIn("git", { status: 0, stdout: "false" });

    const { status, stdout } = start();

    expect(status).toBe(EXIT.INCOMPLETE);
    expect(stdout).toContain("(ENOENT)");
  });

  it("names the signal that ended a command from outside", () => {
    const killed = ["-e", 'process.kill(process.pid, "SIGKILL");'];

    expect(runCommand(process.execPath, killed, {})).toEqual({
      status: null,
      stdout: "",
      end: "SIGKILL",
    });
  });

  it("hands a command its input and no other command any", () => {
    const echo = ["-e", "process.stdin.pipe(process.stdout);"];

    expect(runCommand(process.execPath, echo, {}, { input: "two\nlines" }).stdout).toBe(
      "two\nlines"
    );
    expect(runCommand(process.execPath, echo, {}).stdout).toBe("");
  });

  it("ends a command that never ends, and says it ran out of time", () => {
    const endless = ["-e", 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000);'];

    expect(runCommand(process.execPath, endless, {}, { limit: 200 })).toEqual({
      status: null,
      stdout: "",
      end: "ETIMEDOUT",
    });
  });
});
