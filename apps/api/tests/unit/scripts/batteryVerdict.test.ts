/**
 * @file batteryVerdict.test.ts
 * @description Pins `scripts/testing/battery-verdict.mjs`, the rules of the local battery's
 *   verdict. The battery leaves one `<step>.log` per step and a `steps.tsv` of
 *   `<step>\t<exit code>\t<seconds>` rows in a log directory; `evaluateBattery` reads that directory
 *   and decides GREEN or RED.
 *
 *   Every input is a fixture log directory built in a temp dir, so the suite measures the RULE and
 *   never runs a gate. The rule is fail-closed: GREEN needs every planned step recorded with exit 0,
 *   no toolchain warning line in any log, no unhandled error in a reported run and a tree that did not
 *   change. Each way of being RED is driven here, the missing-input ones included, because a
 *   verdict computed over inputs that were never written must not read as GREEN.
 * @layer infrastructure
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const REPO_ROOT = execFileSync("git", ["rev-parse", "--show-toplevel"], {
  encoding: "utf8",
}).trim();

const VERDICT_MODULE = path.join(REPO_ROOT, "scripts", "testing", "battery-verdict.mjs");

/** The steps every fixture plans; `api` is the one whose log and report carry test counts. */
const STEP_NAMES = ["install", "hooks", "lint", "api"] as const;

interface StepRecord {
  readonly name: string;
  readonly exit: number;
  readonly seconds: number;
}

interface WarningLine {
  readonly log: string;
  readonly line: number;
  readonly text: string;
}

interface SuiteRun {
  readonly step: string;
  readonly files: number | null;
  readonly tests: number | null;
  readonly passed: number | null;
  readonly pending: number | null;
  readonly failed: number | null;
  readonly unhandled: number;
}

interface Verdict {
  readonly status: "GREEN" | "RED";
  readonly reasons: readonly string[];
  readonly steps: readonly StepRecord[];
  readonly warnings: readonly WarningLine[];
  readonly appWarnRecords: {
    readonly total: number;
    readonly messages: readonly { readonly msg: string; readonly count: number }[];
  };
  readonly suiteRuns: readonly SuiteRun[];
}

interface VerdictInput {
  readonly outDir: string;
  readonly expectedSteps: readonly string[];
  readonly dirtyAtEnd: boolean;
}

/**
 * The module's surface as the suite uses it. It is loaded by a computed path because a literal
 * import of an untyped `.mjs` would leave the tests' typecheck scope an implicit-any module.
 */
interface BatteryVerdictModule {
  readonly evaluateBattery: (input: VerdictInput) => Verdict;
}

interface LogDirFixture {
  /** Rows written to `steps.tsv`; `null` leaves the file out. Defaults to every step at exit 0. */
  readonly steps?: readonly StepRecord[] | null;
  /** Log contents by file name; a recorded step with no entry here gets one neutral line. */
  readonly logs?: Readonly<Record<string, string>>;
  /** Vitest JSON reports by file name; `null` leaves that report out. */
  readonly reports?: Readonly<Record<string, object | null>>;
}

let scratchRoot = "";

beforeEach(() => {
  scratchRoot = mkdtempSync(path.join(tmpdir(), "battery-verdict-"));
});

afterEach(() => {
  rmSync(scratchRoot, { recursive: true, force: true });
});

const passingSteps = (): StepRecord[] => STEP_NAMES.map((name) => ({ name, exit: 0, seconds: 7 }));

/** One row of `steps.tsv` as `battery.sh` writes it. */
const rowOf = ({ name, exit, seconds }: StepRecord): string =>
  `${name}\t${String(exit)}\t${String(seconds)}\n`;

const vitestReport = (overrides: Readonly<Record<string, unknown>> = {}): object => ({
  numTotalTests: 3,
  numPassedTests: 3,
  numPendingTests: 0,
  numFailedTests: 0,
  testResults: [{ name: "first.test.ts" }, { name: "second.test.ts" }],
  ...overrides,
});

/** A record of the API's logger, the level as its label, copied from an api run's log. */
const LABEL_RECORD =
  '{"level":"warn","time":"2026-10-18T21:21:30.900Z","pid":2047690,"host":"omnipost-dev","name":"api","service":"omnipost-api","module":"ai","provider":"openai","msg":"Provider not available, trying next provider"}';

/** Writes one battery log directory and returns its path. */
const makeLogDir = (fixture: LogDirFixture = {}): string => {
  const dir = path.join(scratchRoot, "logs");
  mkdirSync(dir, { recursive: true });
  const steps = fixture.steps === undefined ? passingSteps() : fixture.steps;
  if (steps !== null) {
    writeFileSync(path.join(dir, "steps.tsv"), steps.map(rowOf).join(""));
    for (const step of steps) writeFileSync(path.join(dir, `${step.name}.log`), "done\n");
  }
  for (const [name, content] of Object.entries(fixture.logs ?? {})) {
    writeFileSync(path.join(dir, name), content);
  }
  const reports: Record<string, object | null> = {
    "api.json": vitestReport(),
    ...fixture.reports,
  };
  for (const [name, report] of Object.entries(reports)) {
    if (report !== null) writeFileSync(path.join(dir, name), JSON.stringify(report));
  }
  return dir;
};

const loadBatteryVerdict = async (): Promise<BatteryVerdictModule> =>
  (await import(VERDICT_MODULE)) as BatteryVerdictModule;

const evaluate = async (
  outDir: string,
  overrides: Partial<Omit<VerdictInput, "outDir">> = {}
): Promise<Verdict> => {
  const batteryVerdict = await loadBatteryVerdict();
  return batteryVerdict.evaluateBattery({
    outDir,
    expectedSteps: overrides.expectedSteps ?? STEP_NAMES,
    dirtyAtEnd: overrides.dirtyAtEnd ?? false,
  });
};

describe("battery verdict", () => {
  describe("a clean battery", () => {
    it("returns GREEN with no reasons when every planned step exits 0 over clean logs", async () => {
      const outDir = makeLogDir();

      const verdict = await evaluate(outDir);

      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
      expect(verdict.steps).toEqual(passingSteps());
      expect(verdict.warnings).toEqual([]);
      expect(verdict.suiteRuns).toEqual([
        { step: "api", files: 2, tests: 3, passed: 3, pending: 0, failed: 0, unhandled: 0 },
      ]);
    });
  });

  describe("a failing step", () => {
    it("returns RED naming the step when one step exits non-zero", async () => {
      const outDir = makeLogDir({
        steps: passingSteps().map((step) => (step.name === "lint" ? { ...step, exit: 1 } : step)),
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toContain("step lint exit 1");
    });
  });

  describe("toolchain lines", () => {
    it("returns RED recording the line with its log name and line number", async () => {
      const outDir = makeLogDir({
        logs: { "install.log": "Progress: resolved 10\n WARN  deprecated eslint@9.39.5\nDone\n" },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([
        { log: "install.log", line: 2, text: " WARN  deprecated eslint@9.39.5" },
      ]);
      expect(verdict.reasons).toContain("1 warning line(s)");
    });

    it("returns RED for the singular, plural and capitalised forms alike", async () => {
      const outDir = makeLogDir({
        logs: {
          "hooks.log": "ok\n(node:1) Warning: a deprecated API\n2 warnings\nwarn: slow\n",
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings.map((line) => line.line)).toEqual([2, 3, 4]);
    });

    it("records the text cut at 220 characters", async () => {
      const outDir = makeLogDir({ logs: { "lint.log": `warning: ${"x".repeat(400)}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings[0]?.text).toHaveLength(220);
    });

    it("returns GREEN over a --max-warnings 0 command echo", async () => {
      const outDir = makeLogDir({ logs: { "lint.log": "> eslint . --max-warnings 0\nok\n" } });

      const verdict = await evaluate(outDir);

      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it("returns GREEN over file paths and file names that carry warn or warning", async () => {
      const outDir = makeLogDir({
        logs: {
          "lint.log": [
            " - apps/client/components/warning-banner.ts [1:1 - 14:2] (13 lines, 100 tokens)",
            "src/warnings/index.ts",
            "apps/client/hooks/useWarn.tsx",
            "warning-banner.ts",
            "warnings.ts:12:5",
            "packages/ui/src/DeprecationWarning.tsx",
            "",
          ].join("\n"),
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it("returns GREEN over command-line flags that carry the word", async () => {
      const outDir = makeLogDir({
        logs: {
          "lint.log": ["> eslint . --max-warnings=0", "$ node --trace-warnings server.js", ""].join(
            "\n"
          ),
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it("returns GREEN over the architecture step's clean log", async () => {
      const outDir = makeLogDir({
        logs: {
          "architecture.log": [
            "$ depcruise apps/api/src packages --config .dependency-cruiser.cjs --output-type err",
            "",
            "✔ no dependency violations found (1684 modules, 7325 dependencies cruised)",
            "",
          ].join("\n"),
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it.each([
      ["npm's", "npm warn deprecated inflight@1.0.6: This module is not supported"],
      ["pnpm's", " WARN  deprecated eslint@9.39.5"],
      ["a compiler's", "warning: unused import"],
      ["a bracketed", "[WARN] 1 deprecated subdependencies found: @effect/schema@0.69.0"],
      [
        "a plugin's",
        "[boundaries][warning]: Some element descriptors appear to use file patterns.",
      ],
      ["a bundler's", "(!) Warning: some chunks are larger than 500 kB"],
      [
        "eslint's column",
        "  12:5  warning  'x' is assigned a value but never used  no-unused-vars",
      ],
      ["eslint's summary", "✖ 3 problems (0 errors, 3 warnings)"],
      ["dependency-cruiser's", "  warn no-orphans: packages/shared/src/orchestration.ts"],
      [
        "dependency-cruiser's summary",
        "x 27 dependency violations (0 errors, 27 warnings). 1445 modules, 3350 dependencies cruised.",
      ],
      ["node's hint", "(Use `node --trace-deprecation ...` to show where the warning was created)"],
      ["a sentence-ending", "Compiled with 1 warning."],
      ["a path-prefixed", "apps/client/components/warning-banner.ts:3:1: warning: Unexpected any"],
      [
        "a --max-warnings 0 carrying",
        'npm warn Unknown cli config "--max-warnings 0". This will stop working soon.',
      ],
    ])("returns RED over %s warning line", async (_form, line) => {
      const outDir = makeLogDir({ logs: { "lint.log": `ok\n${line}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "lint.log", line: 2, text: line }]);
    });

    it.each([
      ["node's", "(node:1824577) [DEP0040] DeprecationWarning: The punycode module is deprecated."],
      ["python's", "/root/hooks/mod.py:6: DeprecationWarning: x is old"],
      ["an experimental", "(node:7) ExperimentalWarning: VM Modules is an experimental feature"],
    ])("returns RED over %s runtime warning category", async (_form, line) => {
      const outDir = makeLogDir({ logs: { "hooks.log": `ok\n${line}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "hooks.log", line: 2, text: line }]);
    });

    it("returns GREEN over the application's own pino records and counts them per message", async () => {
      const longMessage = "m".repeat(120);
      const outDir = makeLogDir({
        logs: {
          "api.log": [
            '{"level":"warn","msg":"token refresh failed"}',
            '{"level":"warn","msg":"token refresh failed"}',
            '{"level":"warn","msg":"queue paused"}',
            '{"level":"warn","time":1}',
            `{"level":"warn","msg":"${longMessage}"}`,
            "Test Files  2 passed (2)",
            "",
          ].join("\n"),
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
      expect(verdict.appWarnRecords).toEqual({
        total: 5,
        messages: [
          { msg: "token refresh failed", count: 2 },
          { msg: "<no msg field>", count: 1 },
          { msg: "m".repeat(80), count: 1 },
          { msg: "queue paused", count: 1 },
        ],
      });
    });

    /** A package logger's record as pino writes it by default: the level as its number, first. */
    const numericRecord = (level: number, msg: string): string =>
      `{"level":${String(level)},"time":1795169176909,"pid":2419379,"hostname":"dev","name":"health-checks","msg":"${msg}"}`;

    it("returns GREEN over the application's records at warn with the level as pino's number, and counts them per message", async () => {
      const outDir = makeLogDir({
        logs: {
          "api.log": [
            numericRecord(40, "Health alert: warning - cache is degraded"),
            numericRecord(40, "Health alert: warning - cache is degraded"),
            numericRecord(40, "queue paused"),
            "Test Files  2 passed (2)",
            "",
          ].join("\n"),
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
      expect(verdict.appWarnRecords).toEqual({
        total: 3,
        messages: [
          { msg: "Health alert: warning - cache is degraded", count: 2 },
          { msg: "queue paused", count: 1 },
        ],
      });
    });

    it.each([
      ["a record at info that names a warning", numericRecord(30, "a warning was raised")],
      ["a record at error that names a warning", numericRecord(50, "a warning was raised")],
      [
        "a warn record after another tool's text",
        `vite: warning ${numericRecord(40, "queue paused")}`,
      ],
      [
        "a warn record followed by another tool's text",
        `${numericRecord(40, "queue paused")} warning: unused variable`,
      ],
      ["a line that starts as a warn record and is cut", '{"level":40,"time":1,"msg":"a warning'],
      [
        "a warn record that names a warning after a leading space",
        ` ${numericRecord(40, "a warning was raised")}`,
      ],
      [
        "a warn record that another tool's JSON line holds",
        '{"tool":"x","record":{"level":40,"msg":"a warning was raised"}}',
      ],
      [
        "a cut warn record that a whole record follows on the line",
        '{"level":40,"time":1,"msg":"cut{"level":30,"msg":"a warning was raised"}',
      ],
    ])("returns RED over %s", async (_form, line) => {
      const outDir = makeLogDir({ logs: { "api.log": `ok\n${line}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "api.log", line: 2, text: line }]);
      expect(verdict.appWarnRecords.total).toBe(0);
    });

    it("returns GREEN over a labelled record copied from an api run's log, and counts it", async () => {
      const outDir = makeLogDir({ logs: { "api.log": `${LABEL_RECORD}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
      expect(verdict.appWarnRecords).toEqual({
        total: 1,
        messages: [{ msg: "Provider not available, trying next provider", count: 1 }],
      });
    });

    it.each([
      ["a labelled record after another tool's text", `warning: x ${LABEL_RECORD}`],
      [
        "a labelled record followed by another tool's text",
        `${LABEL_RECORD} warning: unused variable`,
      ],
      [
        "a labelled record that another tool's JSON line holds",
        '{"tool":"x","record":{"level":"warn","msg":"a warning was raised"}}',
      ],
      [
        "a line that starts as a labelled record and is cut",
        '{"level":"warn","time":1,"msg":"a warning',
      ],
    ])("returns RED over %s", async (_form, line) => {
      const outDir = makeLogDir({ logs: { "api.log": `ok\n${line}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "api.log", line: 2, text: line.slice(0, 220) }]);
      expect(verdict.appWarnRecords.total).toBe(0);
    });
  });

  describe("coloured lines", () => {
    it.each([
      [
        "ESLint's stylish row, whose severity its formatter colours",
        "  \u001b[2m12:5\u001b[22m  \u001b[33mwarning\u001b[39m  'x' is assigned a value but never used  \u001b[2mno-unused-vars\u001b[22m",
      ],
      ["a line that opens on a coloured word", "\u001b[33mwarning\u001b[39m: x"],
    ])("returns RED over %s", async (_form, line) => {
      const outDir = makeLogDir({ logs: { "lint.log": `ok\n${line}\n` } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "lint.log", line: 2, text: line }]);
    });

    it("returns GREEN over jscpd's coloured path whose file name holds the word", async () => {
      const outDir = makeLogDir({
        logs: {
          "duplicates.log":
            " - \u001b[1m\u001b[32m/root/omni-post-worktrees/chain-battery/apps/admin/components/warning-banner.tsx\u001b[39m\u001b[22m [603:76 - 619:39] (17 lines, 50 tokens)\n",
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });
  });

  describe("vitest's test lines", () => {
    /** Vitest's banner, the first line it writes in each of the battery's vitest logs. */
    const BANNER =
      "\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv4.1.12 \u001b[39m\u001b[90m/root/omni-post-worktrees/chain-battery/apps/api\u001b[39m";
    /** The slow test's line that turned a battery RED with every step at exit 0 on 2026-11-21. */
    const MEASURED_SLOW_LINE =
      "     \u001b[33m\u001b[2m✓\u001b[22m\u001b[39m answers REQUEST_TIMEOUT at 408, in one response that closes the connection, with one warn line \u001b[33m 302\u001b[2mms\u001b[22m\u001b[39m";
    /** A console header as vitest writes it above a test's output, copied from an admin run's log. */
    const CONSOLE_HEADER =
      "\u001b[90mstderr\u001b[2m | tests/unit/hooks/useWebhooks.test.tsx\u001b[2m > \u001b[22m\u001b[2museCreateWebhookSubscription\u001b[2m > \u001b[22m\u001b[2mpropagates ApiError on 4xx";

    /** A vitest log as the battery leaves one: a blank line, the banner, a blank line, its lines. */
    const vitestLog = (...lines: readonly string[]): string =>
      ["", BANNER, "", ...lines, ""].join("\n");

    it("returns GREEN over the measured slow test's line, whose name holds the word", async () => {
      const outDir = makeLogDir({ logs: { "api.log": vitestLog(MEASURED_SLOW_LINE) } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it.each([
      [
        "a failed test's line",
        "\u001b[31m     \u001b[31m×\u001b[31m writes the environment a checkout lacks and warns once\u001b[39m\u001b[32m 74\u001b[2mms\u001b[22m\u001b[39m",
      ],
      [
        "a console header on stderr",
        "\u001b[90mstderr\u001b[2m | tests/unit/hooks/useWebhooks.test.tsx\u001b[2m > \u001b[22m\u001b[2museCreateWebhookSubscription\u001b[2m > \u001b[22m\u001b[2mwarns on 4xx",
      ],
      [
        "a console header on stdout",
        "\u001b[90mstdout\u001b[2m | tests/eval/repurposeTrajectory.eval.test.ts\u001b[2m > \u001b[22m\u001b[2mtrajectory eval — repurpose slice\u001b[2m > \u001b[22m\u001b[2mretries a generation node that throws a transient error, warns once, then completes",
      ],
      [
        "a failure's header",
        "\u001b[41m\u001b[1m FAIL \u001b[22m\u001b[49m tests/unit/scripts/platformStart.test.ts\u001b[2m > \u001b[22mdb:up, the services alone (--services-only)\u001b[2m > \u001b[22mprints a warning when the environment file is missing",
      ],
    ])("reads %s without the test's name", async (_shape, line) => {
      const outDir = makeLogDir({ logs: { "api.log": vitestLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it("reads the line of a test vitest repeated without the test's name", async () => {
      const line = `${MEASURED_SLOW_LINE}\u001b[33m (repeat x9)\u001b[39m`;
      const outDir = makeLogDir({ logs: { "api.log": vitestLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it("returns RED over text that follows a repeated test's count", async () => {
      const line = `${MEASURED_SLOW_LINE} (repeat x9) warning: x`;
      const outDir = makeLogDir({ logs: { "api.log": vitestLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings.map((warning) => warning.line)).toEqual([4]);
    });

    it("returns RED over the output vitest writes under a test's console header", async () => {
      const output =
        "\u001b[22m\u001b[39mWarning: An update to Panel inside a test was not wrapped in act(...)";
      const outDir = makeLogDir({ logs: { "admin.log": vitestLog(CONSOLE_HEADER, output) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "admin.log", line: 5, text: output }]);
    });

    it("returns GREEN over a record a test writes under its console header, and counts it", async () => {
      const outDir = makeLogDir({
        logs: { "admin.log": vitestLog(CONSOLE_HEADER, `\u001b[22m\u001b[39m${LABEL_RECORD}`) },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
      expect(verdict.appWarnRecords).toEqual({
        total: 1,
        messages: [{ msg: "Provider not available, trying next provider", count: 1 }],
      });
    });

    it("returns RED over a record under a console header that another tool's text follows", async () => {
      const output = `\u001b[22m\u001b[39m${LABEL_RECORD} warning: unused variable`;
      const outDir = makeLogDir({ logs: { "admin.log": vitestLog(CONSOLE_HEADER, output) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "admin.log", line: 5, text: output.slice(0, 220) }]);
      expect(verdict.appWarnRecords.total).toBe(0);
    });

    it("returns RED over a runtime category written between vitest's lines", async () => {
      const line =
        "(node:1824577) [DEP0040] DeprecationWarning: The punycode module is deprecated.";
      const outDir = makeLogDir({
        logs: { "api.log": vitestLog(MEASURED_SLOW_LINE, line) },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([{ log: "api.log", line: 5, text: line }]);
    });

    it.each([
      ["a log vitest did not write", "lint.log", `${MEASURED_SLOW_LINE}\n`],
      ["a vitest log, before its banner", "api.log", `${MEASURED_SLOW_LINE}\n${BANNER}\n`],
      [
        "a vitest log, with text after the duration",
        "api.log",
        `${BANNER}\n${MEASURED_SLOW_LINE} warning: x\n`,
      ],
    ])("returns RED over a slow test's line in %s, read whole", async (_where, log, content) => {
      const outDir = makeLogDir({ logs: { [log]: content } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings.map((line) => line.log)).toEqual([log]);
    });
  });

  describe("the record-coverage gate's block lines", () => {
    const GATE_LOG = "fitness.log";
    /** The line the static battery printed on 2026-11-20 for a block its change deleted. */
    const MEASURED_LINE =
      "record-coverage-gate: behaviour change: apps/api/tests/unit/errorHandler.test.ts::should log operational errors as warnings (deletion): its test imports apps/api/src/lib/errors/errorHandler.ts, which this pull request changes";

    /** The log `fitness-steps.mjs` writes: the step that runs the gate, its output behind `| `. */
    const sectionOf = (check: string, ...output: readonly string[]): string =>
      [
        `fitness-steps: start ${check} Every deleted test block has a record`,
        ...output.map((line) => `| ${line}`),
        `fitness-steps: end ${check} passed, 1s: exit 0`,
        "",
      ].join("\n");
    const gateLog = (...output: readonly string[]): string => sectionOf("#54", ...output);

    it("returns GREEN over the measured line, whose block title holds the word", async () => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: gateLog(MEASURED_LINE) } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.reasons).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it.each([
      [
        "refused",
        "record-coverage-gate: refused: pkg/tests/a.test.ts::warns once (deletion): no-record",
      ],
      [
        "live",
        "record-coverage-gate: live: pkg/tests/a.test.ts::logs a warning (rewrite): counted, not refused: a live-tier test needs a running API, which mutation-diff does not start",
      ],
      [
        "no-collector",
        "record-coverage-gate: no-collector: pkg/tests/a.test.ts::Warning banner (deletion): counted, not refused: no collector runs it, so mutation-diff cannot",
      ],
      [
        "playwright",
        "record-coverage-gate: playwright: apps/admin/tests/e2e/a.spec.ts::shows a warning (deletion): counted, not refused: Playwright runs it against a built portal, which mutation-diff does not start",
      ],
      [
        "moved",
        "record-coverage-gate: moved: pkg/tests/a.test.ts::warns on a stale token (deletion): its bodyHash reappears as pkg/tests/b.test.ts::emits a DeprecationWarning",
      ],
    ])("reads a %s line without its block titles", async (_cls, line) => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: gateLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it.each([
      [
        "::",
        "record-coverage-gate: refused: pkg/tests/a.test.ts::parses a::b and warns (deletion): no-record",
      ],
      [
        "the separator ` (deletion): `",
        "record-coverage-gate: behaviour change: pkg/tests/a.test.ts::keeps (deletion): apart from warnings (deletion): its test imports pkg/src/a.ts, which this pull request changes",
      ],
      [
        "the gate's own words",
        "record-coverage-gate: refused: pkg/tests/a.test.ts::refused: pkg/x.ts::warns (rewrite): no-record (deletion): no-record",
      ],
      [
        "a moved line's own phrase",
        "record-coverage-gate: moved: pkg/tests/a.test.ts::says (deletion): its bodyHash reappears as warnings::twice (deletion): its bodyHash reappears as pkg/tests/b.test.ts::warns",
      ],
    ])("reads a title holding %s as the title", async (_holding, line) => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: gateLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.warnings).toEqual([]);
      expect(verdict.status).toBe("GREEN");
    });

    it.each([
      [
        "in the detail",
        "record-coverage-gate: refused: pkg/tests/a.test.ts::warns once (deletion): no-record, warning: the base was not read",
      ],
      [
        "in the path",
        "record-coverage-gate: refused: pkg/tests/a warn b.test.ts::checks once (deletion): no-record",
      ],
      [
        "in a moved line's second path",
        "record-coverage-gate: moved: pkg/tests/a.test.ts::warns once (deletion): its bodyHash reappears as pkg/tests/a warn b.test.ts::warns once",
      ],
    ])("returns RED over a warning word %s of a block line", async (_where, line) => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: gateLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([
        { log: GATE_LOG, line: 2, text: `| ${line}`.slice(0, 220) },
      ]);
    });

    it.each([
      [
        "the gate's own problem",
        "record-coverage-gate: docs/development/testing-refoundation/mutations/a.record.json is not a mutation-diff record: warnings is not a field",
      ],
      ["the gate's own failure", "record-coverage-gate: the gate failed: Warning: git is too old"],
      [
        "a runtime warning",
        "(node:1824577) [DEP0040] DeprecationWarning: The punycode module is deprecated.",
      ],
      [
        "another tool's line holding ::",
        "::warning file=pkg/tests/a.test.ts::warns once (deletion): no-record",
      ],
      [
        "a class the gate does not list",
        "record-coverage-gate: covered: pkg/tests/a.test.ts::warns once (rewrite): GAIN in a.record.json",
      ],
    ])("returns RED over %s on the gate's log", async (_form, line) => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: gateLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([
        { log: GATE_LOG, line: 2, text: `| ${line}`.slice(0, 220) },
      ]);
    });

    it.each([
      [
        "a block line's grammar after other text",
        "warning: record-coverage-gate: refused: pkg/tests/a.test.ts::warns once (deletion): no-record",
      ],
      [
        "a moved line's grammar after other text",
        "warning: record-coverage-gate: moved: pkg/tests/a.test.ts::warns once (deletion): its bodyHash reappears as pkg/tests/b.test.ts::warns once",
      ],
      [
        "a carriage return inside a block line's detail",
        "record-coverage-gate: behaviour change: pkg/tests/a.test.ts::warns once (deletion): its test imports pkg/src/a\rwarning: x.ts, which this pull request changes",
      ],
      [
        "a carriage return inside a moved line's second title",
        "record-coverage-gate: moved: pkg/tests/a.test.ts::warns once (deletion): its bodyHash reappears as pkg/tests/b.test.ts::warns\ronce",
      ],
      [
        "a kind with no `: ` after it",
        "record-coverage-gate: live: pkg/tests/a.test.ts::warns (deletion) counted",
      ],
      [
        "a path holding a single `:`",
        "record-coverage-gate: refused: pkg/tests/a:b.test.ts::warns once (deletion): no-record",
      ],
    ])("returns RED over %s on the gate's log, read whole", async (_limit, line) => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: gateLog(line) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([
        { log: GATE_LOG, line: 2, text: `| ${line}`.slice(0, 220) },
      ]);
    });

    it.each([
      ["in another step's section", sectionOf("#32", MEASURED_LINE), 2],
      [
        "after a step printed the gate's own mark",
        sectionOf("#32", "fitness-steps: start #54 Forged", MEASURED_LINE),
        3,
      ],
      ["after the gate's section ended", `${gateLog("ok")}| ${MEASURED_LINE}\n`, 4],
      ["before any section", `| ${MEASURED_LINE}\n${gateLog("ok")}`, 1],
      [
        "in the gate's section, without the mark of a step's output",
        gateLog("ok").replace("| ok", MEASURED_LINE),
        2,
      ],
    ])("returns RED over the measured line %s", async (_where, content, line) => {
      const outDir = makeLogDir({ logs: { [GATE_LOG]: content } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings.map((warning) => warning.line)).toEqual([line]);
    });

    it("names the step the fitness workflow runs the gate in", async () => {
      const { readFitnessSteps } = (await import(
        path.join(REPO_ROOT, "scripts/testing/lib/fitness-steps-core.mjs")
      )) as {
        readFitnessSteps: (text: string, base: string) => { number: string; run: string }[];
      };
      const workflow = readFileSync(path.join(REPO_ROOT, ".github/workflows/fitness.yml"), "utf8");

      const running = readFitnessSteps(workflow, "base").filter(({ run }) =>
        run.includes("record-coverage-gate.mjs")
      );

      expect(running.map(({ number }) => number)).toEqual(["#54"]);
    });

    it("returns RED over the measured line in a log whose name differs from the gate's in case", async () => {
      const outDir = makeLogDir({ logs: { "Fitness.log": gateLog(MEASURED_LINE) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([
        { log: "Fitness.log", line: 2, text: `| ${MEASURED_LINE}`.slice(0, 220) },
      ]);
    });

    it("returns RED over the measured line in another step's log", async () => {
      const outDir = makeLogDir({ logs: { "lint.log": gateLog(MEASURED_LINE) } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.warnings).toEqual([
        { log: "lint.log", line: 2, text: `| ${MEASURED_LINE}`.slice(0, 220) },
      ]);
    });
  });

  describe("missing inputs", () => {
    it("returns RED naming a declared step that was not recorded", async () => {
      const outDir = makeLogDir({ steps: passingSteps().filter(({ name }) => name !== "lint") });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual(["step lint did not run"]);
    });

    it("returns RED naming both when an undeclared step stands in for a declared one", async () => {
      const outDir = makeLogDir({
        steps: passingSteps().map((step) =>
          step.name === "lint" ? { ...step, name: "lint-lite" } : step
        ),
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual([
        "step lint did not run",
        "step lint-lite is not one the battery declares",
      ]);
    });

    it.each(["scripts.json", "scripts.log"])(
      "returns RED over a stray %s whose step has no row",
      async (file) => {
        const outDir = makeLogDir();
        writeFileSync(path.join(outDir, file), "{}");

        const verdict = await evaluate(outDir);

        expect(verdict.status).toBe("RED");
        expect(verdict.reasons).toEqual(["scripts.json is missing or unreadable"]);
        expect(verdict.suiteRuns.map(({ step }) => step)).toEqual(["scripts", "api"]);
      }
    );

    it("returns RED when steps.tsv is missing", async () => {
      const outDir = makeLogDir({ steps: null });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons.join("\n")).toContain("steps.tsv is missing");
    });

    it("returns RED when the log directory does not exist at all", async () => {
      const verdict = await evaluate(path.join(scratchRoot, "never-written"));

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons.join("\n")).toContain("steps.tsv is missing");
    });

    it("returns RED when a steps.tsv row is not a name and an exit code", async () => {
      const outDir = makeLogDir();
      writeFileSync(
        path.join(outDir, "steps.tsv"),
        "install\t0\t7\nhooks\t0\t7\nlint\tok\t7\napi\t0\t7\n"
      );

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons.join("\n")).toContain("steps.tsv line 3");
    });

    it("returns RED with one reason naming a step recorded twice, keeping its first record", async () => {
      const outDir = makeLogDir();
      writeFileSync(
        path.join(outDir, "steps.tsv"),
        "install\t0\t7\nhooks\t0\t7\nlint\t0\t7\nlint\t1\t7\napi\t0\t7\n"
      );

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual(["step lint recorded twice"]);
      expect(verdict.steps).toEqual(passingSteps());
    });

    it("returns one reason for a step recorded three times", async () => {
      const outDir = makeLogDir();
      writeFileSync(
        path.join(outDir, "steps.tsv"),
        "install\t0\t7\nhooks\t0\t7\nlint\t0\t7\nlint\t0\t7\nlint\t0\t7\napi\t0\t7\n"
      );

      const verdict = await evaluate(outDir);

      expect(verdict.reasons).toEqual(["step lint recorded twice"]);
      expect(verdict.steps.map((step) => step.name)).toEqual([...STEP_NAMES]);
    });

    it("returns RED when a recorded step left no log", async () => {
      const outDir = makeLogDir();
      rmSync(path.join(outDir, "lint.log"));

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toContain("step lint left no log");
    });

    it("returns RED when an api run left no JSON report", async () => {
      const outDir = makeLogDir({ reports: { "api.json": null } });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toContain("api.json is missing or unreadable");
      expect(verdict.suiteRuns[0]?.tests).toBeNull();
    });

    it("returns RED when an api report is valid JSON but not a vitest report", async () => {
      const outDir = makeLogDir();
      writeFileSync(path.join(outDir, "api.json"), "null");

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toContain("api.json is missing or unreadable");
    });
  });

  describe("api runs", () => {
    it("returns RED when an api log carries Unhandled Error", async () => {
      const outDir = makeLogDir({
        logs: { "api.log": "⎯⎯⎯ Unhandled Errors ⎯⎯⎯\nUnhandled Error\nTypeError: boom\n" },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.suiteRuns[0]?.unhandled).toBe(2);
      expect(verdict.reasons.join("\n")).toContain("api: 2 line(s)");
    });

    it("returns RED when an api log carries Worker exited", async () => {
      const outDir = makeLogDir({
        logs: { "api.log": "Error: [vitest-pool]: Worker exited unexpectedly\n" },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.suiteRuns[0]?.unhandled).toBe(1);
    });

    it.each([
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
    ])("returns RED when the %s log carries a lost worker, at exit 0", async (name) => {
      const steps = [
        ...passingSteps().filter((step) => step.name !== name),
        { name, exit: 0, seconds: 7 },
      ];
      const outDir = makeLogDir({
        steps,
        logs: { [`${name}.log`]: "Error: [vitest-pool]: Worker exited unexpectedly\n" },
        reports: { "scripts.json": name === "scripts" ? vitestReport() : null },
      });

      const verdict = await evaluate(outDir, { expectedSteps: steps.map((step) => step.name) });

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual([`${name}: 1 line(s) with Worker exited or Unhandled Error`]);
    });

    it("returns RED when the log of a step no list names carries an unhandled error", async () => {
      const outDir = makeLogDir({
        steps: [...passingSteps(), { name: "added-later", exit: 0, seconds: 7 }],
        logs: { "added-later.log": "Unhandled Error\n" },
      });

      const verdict = await evaluate(outDir, {
        expectedSteps: [...passingSteps().map((step) => step.name), "added-later"],
      });

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual([
        "added-later: 1 line(s) with Worker exited or Unhandled Error",
      ]);
    });

    it("counts no unhandled line for a slow test whose name holds the phrase", async () => {
      const outDir = makeLogDir({
        logs: {
          "api.log": [
            "",
            "\u001b[1m\u001b[30m\u001b[46m RUN \u001b[49m\u001b[39m\u001b[22m \u001b[36mv4.1.12 \u001b[39m\u001b[90m/root/omni-post-worktrees/chain-battery/apps/api\u001b[39m",
            "",
            "     \u001b[33m\u001b[2m✓\u001b[22m\u001b[39m returns RED when an api log carries Unhandled Error or Worker exited \u001b[33m 302\u001b[2mms\u001b[22m\u001b[39m",
            "",
          ].join("\n"),
        },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.suiteRuns[0]?.unhandled).toBe(0);
      expect(verdict.status).toBe("GREEN");
    });

    it("returns RED when an api report counts a failed test", async () => {
      const outDir = makeLogDir({
        reports: { "api.json": vitestReport({ numPassedTests: 2, numFailedTests: 1 }) },
      });

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toContain("api: 1 failed test(s)");
    });
  });

  describe("the gate suites' run", () => {
    it("returns RED when the scripts step's report counts a failed test", async () => {
      const outDir = makeLogDir({
        steps: [...passingSteps(), { name: "scripts", exit: 0, seconds: 7 }],
        reports: { "scripts.json": vitestReport({ numPassedTests: 2, numFailedTests: 1 }) },
      });

      const verdict = await evaluate(outDir, { expectedSteps: [...STEP_NAMES, "scripts"] });

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual(["scripts: 1 failed test(s)"]);
    });

    it("returns RED when the scripts step ran and left no JSON report", async () => {
      const outDir = makeLogDir({
        steps: [...passingSteps(), { name: "scripts", exit: 0, seconds: 7 }],
      });

      const verdict = await evaluate(outDir, { expectedSteps: [...STEP_NAMES, "scripts"] });

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual(["scripts.json is missing or unreadable"]);
    });
  });

  describe("a row that is no run", () => {
    const BASE = "0123456789abcdef0123456789abcdef01234567";

    it.each([
      [
        "a skip with its base and its reason",
        `scripts\tskipped\t0\t${BASE}\tnothing it reads changed\n`,
      ],
      ["a skip in the place of the exit code", "scripts\tskipped\t0\n"],
      ["a fourth field", "scripts\t0\t7\tnote\n"],
    ])("returns RED over %s, and records no step for it", async (_what, row) => {
      const outDir = makeLogDir();
      writeFileSync(path.join(outDir, "steps.tsv"), `${passingSteps().map(rowOf).join("")}${row}`);

      const verdict = await evaluate(outDir, { expectedSteps: [...STEP_NAMES, "scripts"] });

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual([
        "step scripts did not run",
        `steps.tsv line 5 is not "<step>\\t<exit code>\\t<seconds>": ${row.trimEnd()}`,
      ]);
      expect(verdict.steps).toEqual(passingSteps());
    });
  });

  describe("durations", () => {
    it("records the seconds each step took", async () => {
      const outDir = makeLogDir({
        steps: passingSteps().map((step, index) => ({ ...step, seconds: index * 60 })),
      });

      const verdict = await evaluate(outDir);

      expect(verdict.steps.map((step) => step.seconds)).toEqual([0, 60, 120, 180]);
    });

    it("returns RED naming the row when a step's seconds are missing", async () => {
      const outDir = makeLogDir();
      writeFileSync(
        path.join(outDir, "steps.tsv"),
        "install\t0\t7\nhooks\t0\nlint\t0\t7\napi\t0\t7\n"
      );

      const verdict = await evaluate(outDir);

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toContain(
        'steps.tsv line 2 is not "<step>\\t<exit code>\\t<seconds>": hooks\t0'
      );
    });
  });

  describe("the tree", () => {
    it("returns RED when the tree changed during the battery", async () => {
      const outDir = makeLogDir();

      const verdict = await evaluate(outDir, { dirtyAtEnd: true });

      expect(verdict.status).toBe("RED");
      expect(verdict.reasons).toEqual(["tree changed during the battery"]);
    });
  });
});
