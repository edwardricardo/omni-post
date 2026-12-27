/**
 * @file unusedCodeGate.test.ts
 * @description Pins `scripts/testing/unused-code/gate.mjs`, fitness #60, from end to end over a
 *   small planted repository that git tracks: the clean run, the red path of each of the six
 *   groups, the two lists, the update that only removes, and each way of not measuring, which exits
 *   3 and never renders as clean.
 * @layer infrastructure
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  fixtureTextOf,
  plantTree,
  type PlantedTree,
} from "./unusedCodeTree.test-helpers.js";

interface GateModule {
  readonly runCli: (
    argv: readonly string[],
    run?: { measureTree?: (root: string) => never; base?: string }
  ) => Promise<{ code: number; output: string }>;
}

const GATE = path.join(REPO_ROOT, "scripts/testing/unused-code/gate.mjs");
const { runCli } = (await import(GATE)) as GateModule;

const RUN_LIMIT_MS = 60_000;
const BASELINE = "scripts/testing/unused-code/baseline.json";
const DECLARED = "scripts/testing/unused-code/declared.json";
const TEXT = "packages/shared/src/text.ts";
const EVENTS = "packages/core/domain/src/events.ts";
const INDEX = "apps/api/src/index.ts";
const ROUTES = "apps/api/src/routes.ts";
const TABLE = "apps/api/route-table.json";
const CHAIN = "docs/product/plan/chain.md";

interface Run {
  readonly code: number;
  readonly lines: readonly string[];
  /** The baseline after the run, as the tree holds it. */
  readonly baseline: string;
}

type Edit = (text: string) => string | null;

const git = (root: string, ...args: string[]): void => {
  const identity = ["-c", "user.name=planted", "-c", "user.email=planted@example.test"];
  execFileSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], { cwd: root });
};

/** Plants the fixture, commits it, and tracks the edits over that commit. */
const plantEdited = (edits: Readonly<Record<string, Edit>> = {}): PlantedTree => {
  const tree = plantTree("gate");
  git(tree.root, "init", "--quiet");
  git(tree.root, "add", "--all");
  git(tree.root, "commit", "--quiet", "--message", "base");
  for (const [file, edit] of Object.entries(edits)) {
    const text = edit(fixtureTextOf("gate", file));
    const target = path.join(tree.root, file);
    if (text === null) {
      rmSync(target);
      continue;
    }
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  git(tree.root, "add", "--all");
  return tree;
};

/** Plants the tree with the edits and runs the gate over it. */
const runOver = async (
  edits: Readonly<Record<string, Edit>> = {},
  mode: readonly string[] = [],
  base = ""
): Promise<Run> => {
  const { root, remove } = plantEdited(edits);
  try {
    const { code, output } = await runCli(["--root", root, ...mode], { base });
    const baseline = readFileSync(path.join(root, BASELINE), "utf8");
    return { code, lines: output.trimEnd().split("\n"), baseline };
  } finally {
    remove();
  }
};
const append =
  (more: string) =>
  (text: string): string =>
    `${text}\n${more}\n`;
const violations = ({ lines }: Run): string[] =>
  lines.filter((line) => /: (nothing uses|settled|moved|declaration|not measured)/.test(line));

describe("the unused-code gate", () => {
  it(
    "exits 0 with the counts of each group when both lists hold every finding",
    async () => {
      const run = await runOver();
      expect(run.lines).toEqual([
        expect.stringMatching(
          /^unused-code-gate: \d+ declarations, 3 routes; code 3, route-caller 0, route-unnamed 2, event 1, wiring 1, env 1; 6 in the baseline, 2 declared; 0 violations$/
        ),
      ]);
      expect(run.code).toBe(0);
    },
    RUN_LIMIT_MS
  );

  it.each([
    [
      "code",
      { [TEXT]: append('export const extra = (): string => "extra";') },
      `[code] ${TEXT}:9 extra: no-ref`,
    ],
    [
      "code only a test calls",
      {
        [TEXT]: append('export const extra = (): string => "extra";'),
        "packages/shared/tests/extra.test.ts": () =>
          'import { extra } from "../src/text.js";\nextra();\n',
      },
      `[code] ${TEXT}:9 extra: test-only`,
    ],
    [
      "a route called with another method only",
      {
        "packages/vendor/src/fastify.ts": (text: string) =>
          text.replace("\n}", "\n  post(path: string, handler: () => Promise<unknown>): void;\n}"),
        [ROUTES]: (text: string) =>
          text.replace(
            '  app.get("/metrics"',
            '  app.post("/posts", async () => null);\n  app.get("/metrics"'
          ),
      },
      `[route-caller] ${ROUTES}:6 POST /posts: its path is called with other methods only`,
    ],
    [
      "a route nothing names",
      {
        [ROUTES]: (text: string) =>
          text.replace(
            '  app.get("/metrics"',
            '  app.get("/drafts", async () => null);\n  app.get("/metrics"'
          ),
        [TABLE]: () => '["/drafts", "/metrics", "/posts", "/posts/{id}"]\n',
      },
      `[route-unnamed] ${ROUTES}:6 GET /drafts: no screen or worker names it`,
    ],
    [
      "an event nothing subscribes to",
      { [EVENTS]: (text: string) => text.replace('  PostArchived: "post.archived",\n', "") },
      `[event] ${EVENTS}:13 PostArchived: nothing subscribes to it`,
    ],
    [
      "a command with no handler",
      {
        "packages/shared/src/cqrs.ts": (text: string) =>
          text.replace("} as const", '  SEND_POST: "post.send",\n} as const'),
      },
      "[wiring] packages/shared/src/cqrs.ts:4 command SEND_POST: no handler is registered for it",
    ],
    [
      "a variable no module declares",
      { [INDEX]: append("void process.env.ANOTHER_FLAG;") },
      `[env] ${INDEX}:36 ANOTHER_FLAG: no validated module declares it`,
    ],
  ])(
    "exits 1 and names the finding when the tree gains %s",
    async (_what, edits, finding) => {
      const run = await runOver(edits);
      expect(violations(run).map((line) => line.replace(/:\d+ /, ":N "))).toContain(
        `unused-code-gate: nothing uses ${finding}`.replace(/:\d+ /, ":N ")
      );
      expect(run.code).toBe(1);
    },
    RUN_LIMIT_MS
  );

  it(
    "exits 1 and asks to drop the entry when the code of the baseline left",
    async () => {
      const edits = {
        [TEXT]: (text: string) => text.slice(0, text.indexOf("\nexport function forgotten")),
        "packages/shared/tests/text.test.ts": () => "export {};\n",
      };
      const run = await runOver(edits);
      expect(violations(run)).toEqual([
        `unused-code-gate: settled, drop it with --update: [code] ${TEXT} forgotten`,
      ]);
      expect(run.code).toBe(1);
      expect(run.baseline).toBe(fixtureTextOf("gate", BASELINE));
      const updated = await runOver(edits, ["--update"]);
      expect(updated.code).toBe(0);
      expect(JSON.parse(updated.baseline)).toEqual({
        code: {
          "apps/api/src/infrastructure/container/types.ts": ["TOKENS.Mailer"],
          [EVENTS]: ["PostDeleted"],
        },
        event: { [EVENTS]: ["PostDeleted"] },
        wiring: { "apps/api/src/infrastructure/container/types.ts": ["TOKENS.Mailer"] },
        env: { [INDEX]: ["UNDECLARED_FLAG"] },
      });
    },
    RUN_LIMIT_MS
  );

  it(
    "exits 1 and leaves the baseline as it was when --update meets a new finding",
    async () => {
      const run = await runOver({ [TEXT]: append('export const extra = (): string => "extra";') }, [
        "--update",
      ]);
      expect(run.code).toBe(1);
      expect(run.baseline).not.toContain("extra");
    },
    RUN_LIMIT_MS
  );

  it.each([
    [
      "the plan record it waits for closes",
      {
        [CHAIN]: (text: string) =>
          text.replace("No screen shows one post. Done: the page exists.", "Closed by #901. Done."),
      },
      `route-unnamed ${ROUTES} GET /posts/{id}: the plan's POST-DETAIL is closed-by-pull-request`,
    ],
    [
      "its evidence leaves",
      { "prometheus/prometheus.yml": () => "scrape_configs: []\n" },
      `route-unnamed ${ROUTES} GET /metrics: prometheus/prometheus.yml does not hold its text`,
    ],
    [
      "a screen starts to call the route",
      {
        "apps/client/app/page.tsx": (text: string) =>
          text.replace("  return null;", "  await request(`/posts/${1}`);\n  return null;"),
      },
      `route-unnamed ${ROUTES} GET /posts/{id}: the detectors no longer report it, so the entry leaves`,
    ],
  ])(
    "exits 1 and names the declaration when %s",
    async (_what, edits, problem) => {
      const run = await runOver(edits);
      expect(violations(run)).toEqual([`unused-code-gate: declaration ${problem}`]);
      expect(run.code).toBe(1);
    },
    RUN_LIMIT_MS
  );

  it.each([
    [
      "an entry point is missing",
      { "apps/workers/src/bootstrap.ts": () => null },
      "the entry point apps/workers/src/bootstrap.ts is not in the graph",
    ],
    [
      "the route table is missing",
      { [TABLE]: () => null },
      "apps/api/route-table.json could not be read",
    ],
    ["a manifest is not JSON", { "package.json": () => "{" }, "package.json is not JSON"],
    [
      "the route table is not JSON",
      { [TABLE]: () => "[" },
      "apps/api/route-table.json is not JSON",
    ],
    [
      "the route table is empty",
      { [TABLE]: () => "[]" },
      "apps/api/route-table.json holds no list of routes",
    ],
    ["a list is not JSON", { [BASELINE]: () => "{" }, `${BASELINE} is not JSON`],
    [
      "a declaration has no proof",
      { [DECLARED]: (text: string) => text.replace('"plan": "POST-DETAIL"', '"plan": ""') },
      `${DECLARED}: entry 2 names no record of the plan`,
    ],
    [
      "the source registers a route the table does not hold",
      {
        [ROUTES]: (text: string) =>
          text.replace(
            '  app.get("/metrics"',
            '  app.get("/drafts", async () => null);\n  app.get("/metrics"'
          ),
      },
      `${ROUTES}:6 registers GET /drafts, which ${TABLE} does not hold`,
    ],
    [
      "the table holds a route the source does not register",
      { [TABLE]: () => '["/drafts", "/metrics", "/posts", "/posts/{id}"]\n' },
      `${TABLE} holds /drafts, which the source does not register`,
    ],
    [
      "the source registers no route",
      { [ROUTES]: () => "export async function postRoutes(_app: unknown): Promise<void> {}\n" },
      "no route registration was found",
    ],
    [
      "a route's path cannot be read",
      {
        [ROUTES]: append(
          "export const late = (app: FastifyInstance, at: string) => app.get(at, async () => null);"
        ),
      },
      "the path of the route cannot be read",
    ],
    [
      "a subscription's event cannot be read",
      {
        [INDEX]: append(
          "export const on = (type: string) => dispatcher.register(type, () => undefined);"
        ),
      },
      "subscribes to type, not readable",
    ],
    [
      "a source file has a syntax error",
      { [TEXT]: append("export const broken = (") },
      `${TEXT}: has a syntax error`,
    ],
    ["the plan cannot be parsed", { "docs/product/PLAN.md": () => "# The plan\n" }, "The chain"],
    [
      "production code imports a file that does not exist",
      { [INDEX]: append('export { gone } from "./gone.js";') },
      "production code imports ./gone.js, which resolves to no file",
    ],
  ])(
    "exits 3 and judges nothing when %s",
    async (_what, edits, problem) => {
      const run = await runOver(edits);
      expect(run.lines.join("\n")).toContain(problem);
      expect(run.lines.at(-1)).toMatch(/\d+ problems; the lists were not judged$/);
      expect(run.code).toBe(3);
    },
    RUN_LIMIT_MS
  );

  it(
    "exits 3 when git cannot list the repository's files",
    async () => {
      const { root, remove } = plantTree("gate");
      try {
        const { code, output } = await runCli(["--root", root], { base: "" });
        expect(output).toContain("not measured: git ls-files failed in ");
        expect(code).toBe(3);
      } finally {
        remove();
      }
    },
    RUN_LIMIT_MS
  );

  it.each([[[]], [["--json"]]])(
    "exits 3 with the message when the reading throws and the arguments are %j",
    async (mode) => {
      const measureTree = (): never => {
        throw new Error("the graph has no node 7");
      };
      expect(await runCli(mode, { measureTree, base: "" })).toEqual({
        code: 3,
        output: "unused-code-gate: not measured: the graph has no node 7\n",
      });
    }
  );

  it(
    "exits 3 with the errors in the document when --json could not measure",
    async () => {
      const run = await runOver({ [TEXT]: append("export const broken = (") }, ["--json"]);
      expect(JSON.parse(run.lines.join("\n"))).toMatchObject({
        errors: [`${TEXT}: has a syntax error`],
      });
      expect(run.code).toBe(3);
    },
    RUN_LIMIT_MS
  );

  it(
    "exits 1 and names the token when its registration takes several lines and nothing reads it",
    async () => {
      const run = await runOver({
        [INDEX]: append("container.register(\n  TOKENS.Mailer,\n  () => used()\n);"),
        [BASELINE]: (text) => text.replace(/ {2}"wiring".*\n/, ""),
      });
      expect(violations(run)).toContain(
        "unused-code-gate: nothing uses [wiring] apps/api/src/infrastructure/container/types.ts:3 TOKENS.Mailer: nothing reads it"
      );
      expect(run.code).toBe(1);
    },
    RUN_LIMIT_MS
  );

  it.each(["", "HEAD"])(
    "exits 1 and follows the entry with --update when its file was renamed and the base is '%s'",
    async (base) => {
      const moved = "packages/shared/src/words.ts";
      const edits = {
        [TEXT]: () => null,
        [moved]: () => fixtureTextOf("gate", TEXT),
        [INDEX]: (text: string) => text.replace("src/text.js", "src/words.js"),
        "packages/shared/tests/text.test.ts": (test: string) => test.replace("text.js", "words.js"),
      };
      const run = await runOver(edits, [], base);
      expect(violations(run)).toEqual([
        `unused-code-gate: moved, follow it with --update: [code] ${TEXT} forgotten is in ${moved}`,
      ]);
      expect(run.code).toBe(1);
      const updated = await runOver(edits, ["--update"], base);
      expect(updated.code).toBe(0);
      expect(JSON.parse(updated.baseline)).toMatchObject({ code: { [moved]: ["forgotten"] } });
      expect(updated.baseline).not.toContain(TEXT);
    },
    RUN_LIMIT_MS
  );

  it.each(["", "HEAD"])(
    "exits 1 and adds nothing with --update when a new thing has the name of one that left and the base is '%s'",
    async (base) => {
      const other = "packages/shared/src/other.ts";
      const edits = {
        [TEXT]: (text: string) => text.slice(0, text.indexOf("\nexport function forgotten")),
        [other]: () => "export function forgotten(): number {\n  return 7;\n}\n",
        "packages/shared/tests/text.test.ts": () => "export {};\n",
      };
      const run = await runOver(edits, ["--update"], base);
      expect(violations(run)).toEqual([
        `unused-code-gate: nothing uses [code] ${other}:1 forgotten: no-ref`,
      ]);
      expect(run.code).toBe(1);
      expect(run.baseline).not.toContain("forgotten");
    },
    RUN_LIMIT_MS
  );

  it(
    "exits 1 when a declaration's evidence is a link out of the repository",
    async () => {
      const { root, remove } = plantEdited();
      const outside = mkdtempSync(path.join(tmpdir(), "outside-"));
      try {
        writeFileSync(path.join(outside, "scrape.yml"), "metrics_path: /metrics\n");
        rmSync(path.join(root, "prometheus/prometheus.yml"));
        symlinkSync(path.join(outside, "scrape.yml"), path.join(root, "prometheus/prometheus.yml"));
        git(root, "add", "--all");
        const { code, output } = await runCli(["--root", root], { base: "" });
        expect(output).toContain("prometheus/prometheus.yml does not hold its text");
        expect(code).toBe(1);
      } finally {
        remove();
        rmSync(outside, { recursive: true, force: true });
      }
    },
    RUN_LIMIT_MS
  );

  describe("against the commit a change starts from", () => {
    /** Commits the fixture with one baseline, writes another and runs the gate against the first. */
    const runAgainst = async (
      atBase: Edit,
      atHead: Edit,
      base = "HEAD"
    ): Promise<{ code: number; output: string }> => {
      const { root, remove } = plantTree("gate", {
        [BASELINE]: atBase(fixtureTextOf("gate", BASELINE)),
      });
      try {
        git(root, "init", "--quiet");
        git(root, "add", "--all");
        git(root, "commit", "--quiet", "--message", "base");
        writeFileSync(path.join(root, BASELINE), atHead(fixtureTextOf("gate", BASELINE)) ?? "");
        git(root, "add", "--all");
        return await runCli(["--root", root], { base });
      } finally {
        remove();
      }
    };
    const whole = (text: string): string => text;
    const withoutForgotten = (text: string): string =>
      text.replace(/ *"packages\/shared\/src\/text\.ts": \["forgotten"\],\n/, "");

    it(
      "exits 0 when the list is the base's",
      async () => {
        expect((await runAgainst(whole, whole)).code).toBe(0);
      },
      RUN_LIMIT_MS
    );

    it(
      "exits 1 and names the entry when the list took one the base did not hold",
      async () => {
        const { code, output } = await runAgainst(withoutForgotten, whole);
        expect(output).toContain(
          `the baseline took an entry its base did not hold: [code] ${TEXT} forgotten`
        );
        expect(code).toBe(1);
      },
      RUN_LIMIT_MS
    );

    it(
      "exits 0 when the base had no list yet",
      async () => {
        expect((await runAgainst(() => null, whole)).code).toBe(0);
      },
      RUN_LIMIT_MS
    );

    it.each([
      ["names no commit", whole, "no-such-ref", "the baseline of no-such-ref could not be read"],
      ["held a list that is not JSON", () => "{", "HEAD", `${BASELINE} of HEAD is not JSON`],
      ["held a list with an unknown group", () => '{ "other": {} }', "HEAD", "other is no group"],
    ])(
      "exits 3 when the base %s",
      async (_what, atBase, base, problem) => {
        const { code, output } = await runAgainst(atBase, whole, base);
        expect(output).toContain(problem);
        expect(code).toBe(3);
      },
      RUN_LIMIT_MS
    );
  });

  it(
    "prints the findings as JSON on standard output and exits 0 when asked for them alone",
    () => {
      const { root, remove } = plantEdited();
      try {
        const run = spawnSync(process.execPath, [GATE, "--root", root, "--json"], {
          encoding: "utf8",
          env: { ...process.env, FITNESS_BASE_REF: "" },
        });
        const { errors, findings } = JSON.parse(run.stdout) as {
          errors: string[];
          findings: { group: string }[];
        };
        expect(errors).toEqual([]);
        expect(findings.map(({ group }) => group)).toEqual([
          "code",
          "code",
          "code",
          "env",
          "event",
          "route-unnamed",
          "route-unnamed",
          "wiring",
        ]);
        expect([run.status, run.stderr]).toEqual([0, ""]);
      } finally {
        remove();
      }
    },
    RUN_LIMIT_MS
  );

  it.each([[["--other"]], [["--update", "--json"]], [["--root"]], [["--root", ""]]])(
    "exits 2 with the usage when the arguments are %j",
    async (argv) => {
      const { code, output } = await runCli(argv);
      expect(output).toMatch(/^usage: node scripts\/testing\/unused-code\/gate\.mjs /);
      expect(code).toBe(2);
    }
  );
});
