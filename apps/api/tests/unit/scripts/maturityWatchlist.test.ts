/**
 * @file maturityWatchlist.test.ts
 * @description Pins `scripts/testing/maturity-watchlist.mjs`: the list of versions that entered
 *   inside the 7-day maturity buffer, reviewed 7 and 14 days after publication. `validate` refuses
 *   each malformed shape, a review dated after the day it runs, and a review dated before its
 *   milestone unless it carries an early reason and is at most 2 days early. `dueToday` returns
 *   every unrecorded review on or past its milestone with the days it is overdue, counting an early
 *   review as recorded, and `--check`, the CI step, exits 1 naming every problem of a list
 *   written to a scratch file and every review more than 3 days overdue, and an entry id that would
 *   cut an issue's marker short. `--remind` acts only on the issues the workflow's bot opened: it
 *   plans one issue action per due review, reopening the issue of a review still unrecorded after a
 *   closing, writes a review's marker into an open issue that bears its title and carries none, and
 *   closes, saying only what is true, an open issue that belongs to no review of the list; an issue
 *   another author opened gets one line that says it was left alone. An issue belongs to the review
 *   its body's marker names, or, with no marker, to the review whose title it bears; it is found
 *   page by page whatever its last update, and a listing that fails on any page acts on nothing. An
 *   injected fetch stands in for the GitHub API, answering each route and recording every call; one
 *   fake answers the issue listing as GitHub does, by state, `since` and page, and another keeps
 *   what a run writes so the next run reads it.
 * @layer infrastructure
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

type Entry = Record<string, unknown>;
type List = { entries: Entry[] };
type Outcome = { exitCode: number; messages: string[] };
/** An issue's author as the listing gives it. */
type Author = { login: string; type: string };
type Issue = {
  number: number;
  title: string;
  state: string;
  closed_at: string | null;
  body?: string | null;
  user?: Author | null;
};
/** An issue as GitHub lists it, with the fields the listing filters on and the body it carries. */
type ListedIssue = Issue & { body: string | null; updated_at: string };
type Routes = Record<string, { status: number; body?: unknown }>;
type Fetch = (url: string, init: { method: string; body?: string }) => Promise<Response>;
type Io = { env?: Record<string, string>; file?: string; fetchImpl?: Fetch };
/** The module's surface; a literal import of an untyped `.mjs` would be an implicit any. */
type WatchlistModule = {
  validate: (list: unknown, today?: string) => string[];
  dueToday: (list: List, today: string) => { milestone: string; overdueDays: number }[];
  planReminders: (list: List, today: string, issues: Issue[]) => Record<string, unknown>[];
  runCli: (argv: string[], io?: { file?: string }) => Outcome;
  runRemind: (argv: string[], io?: Io) => Promise<Outcome>;
};

const ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPT = path.join(ROOT, "scripts/testing/maturity-watchlist.mjs");
const watchlist = (await import(SCRIPT)) as WatchlistModule;
const { validate, dueToday, planReminders, runCli, runRemind } = watchlist;
const TITLE = "Maturity review due: left-pad@1.3.1 (7-day)";
const FINAL_TITLE = "Maturity review due: left-pad@1.3.1 (14-day)";
const ENV = { GITHUB_TOKEN: "token", GITHUB_REPOSITORY: "o/r" };
/** The first page of the reminder's listing: every issue of the label, whatever its last update. */
const LIST_QUERY = "GET /issues?labels=maturity-review&state=all&per_page=100&page=1";

const pkg = (overrides: Entry = {}): Entry => ({
  kind: "package",
  name: "left-pad",
  version: "1.3.1",
  published: "2026-10-02T12:00:00.000Z",
  entered: { date: "2026-10-03", commit: "abc1234", pr: 1 },
  milestones: { maturity: "2026-10-09", final: "2026-10-16" },
  reviews: {},
  ...overrides,
});
const dated = (overrides: Entry = {}): Entry => ({
  kind: "date",
  ...{ id: "node-26", title: "Node 26", due: "2026-10-28", refs: ["task 0.16"], reviews: {} },
  ...overrides,
});
const one = (entry: Entry): List => ({ entries: [entry] });
const review = (date: string, outcome = "clean") => ({ maturity: { date, outcome, note: "" } });
/** A 7-day review dated before its milestone, carrying the reason an early review must give. */
const earlyReview = (date: string, reason = "recorded early on the owner's instruction") => ({
  maturity: { date, outcome: "clean", note: "", early: { reason } },
});
/** The fixture's 7-day milestone, and the day the validation cases are measured on. */
const MATURITY_DAY = "2026-10-09";
const BOTH_REVIEWED = {
  ...review("2026-10-09"),
  final: { date: "2026-10-16", outcome: "clean", note: "" },
};
/** The author the listing gives every issue the reminder opens: the workflow's bot. */
const BOT: Author = { login: "github-actions[bot]", type: "Bot" };
/** A person's account, the author of an issue of the label the reminder did not open. */
const PERSON: Author = { login: "octocat", type: "User" };
/** An issue body that carries the marker of the review `key`: the entry's id and the milestone. */
const marked = (key: string) => `Opened by the reminder.\n\n<!-- maturity-watchlist: ${key} -->`;
/** The reminder's own issue of the fixture's 7-day review, carrying that review's marker. */
const issueIn = (state: string, closedAt: string | null = null): Issue[] => [
  {
    ...{ number: 7, title: TITLE, state, closed_at: closedAt },
    ...{ body: marked("left-pad@1.3.1 maturity"), user: BOT },
  },
];
const CLOSED_EARLIER = issueIn("closed", "2026-10-09T14:00:00Z");

let dir = "";
let file = "";
let calls: string[] = [];

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "maturity-watchlist-test-"));
  file = path.join(dir, "list.json");
  calls = [];
  writeFileSync(file, JSON.stringify({ entries: [pkg(), dated()] }));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Answers `METHOD /path` from `routes`, 404 otherwise, and records `METHOD /path?query`. */
const github =
  (routes: Routes): Fetch =>
  async (url, { method, body }) => {
    const call = `${method} ${url.replace("https://api.github.com/repos/o/r", "")}`;
    const route = call.split("?")[0] ?? call;
    calls.push(call);
    if (body?.includes('"labels":["maturity-review"]')) calls.push("with the label");
    if (body?.includes('"state":"open"')) calls.push("reopening it");
    const reply = routes[route] ?? { status: 404, body: { message: "Not Found" } };
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status });
  };
const CREATED = { status: 201 };
const listed = (body: unknown[]): Routes => ({ "GET /issues": { status: 200, body } });
const remindOn = (today: string, routes: Routes) =>
  runRemind(["--remind", "--today", today], { env: ENV, file, fetchImpl: github(routes) });
const remind = (routes: Routes) => remindOn("2026-10-09", routes);
const check = (today: string) => runCli(["--check", "--today", today], { file });
/**
 * An open issue of the fixture's 7-day review as the listing returns it, opened by the reminder
 * with no marker and last updated that day.
 */
const listedIssue = (overrides: Partial<ListedIssue> = {}): ListedIssue => ({
  number: 7,
  title: TITLE,
  state: "open",
  closed_at: null,
  body: null,
  user: BOT,
  updated_at: "2026-10-09T13:00:00Z",
  ...overrides,
});
/**
 * Answers `GET /issues` as GitHub does for the parameters the reminder may send (`state`, `since`,
 * `per_page`, `page`) over `issues`, in the order given, and every other route as `github` does.
 */
const githubListing =
  (issues: ListedIssue[], routes: Routes = {}): Fetch =>
  async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method !== "GET" || !pathname.endsWith("/issues")) return github(routes)(url, init);
    calls.push(`GET ${url.replace("https://api.github.com/repos/o/r", "")}`);
    const state = searchParams.get("state") ?? "open";
    const since = searchParams.get("since") ?? "";
    const perPage = Number(searchParams.get("per_page") ?? "30");
    const page = Number(searchParams.get("page") ?? "1");
    const kept = issues.filter(
      (issue) => (state === "all" || issue.state === state) && issue.updated_at >= since
    );
    const body = JSON.stringify(kept.slice((page - 1) * perPage, page * perPage));
    return new Response(body, { status: 200 });
  };
const remindListing = (today: string, issues: ListedIssue[], routes: Routes = {}) =>
  runRemind(["--remind", "--today", today], {
    env: ENV,
    file,
    fetchImpl: githubListing(issues, routes),
  });
/**
 * A repository that keeps what the reminder writes: an edit of issue N sets the fields it sends on
 * that issue of `issues`, so the next run lists them, and every route answers as `githubListing`
 * does over `issues` and `routes`.
 */
const githubKeeping =
  (issues: ListedIssue[], routes: Routes): Fetch =>
  async (url, init) => {
    const patched = /\/issues\/(\d+)$/.exec(new URL(url).pathname);
    const issue = issues.find(({ number }) => number === Number(patched?.[1]));
    if (init.method === "PATCH" && issue) Object.assign(issue, JSON.parse(init.body ?? "{}"));
    return githubListing(issues, routes)(url, init);
  };
/**
 * Answers page 1 of the listing with `firstPage` and page 2 with `reply`, recording both, and every
 * other route as `github` does over `routes`.
 */
const listingFailingOnPage2 =
  (firstPage: ListedIssue[], reply: { status: number; body?: unknown }, routes: Routes): Fetch =>
  async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method !== "GET" || !pathname.endsWith("/issues")) return github(routes)(url, init);
    calls.push(`GET ${url.replace("https://api.github.com/repos/o/r", "")}`);
    const answer = searchParams.get("page") === "1" ? { status: 200, body: firstPage } : reply;
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
  };
/** Closed issues of the reminder whose titles name no review of the fixture: pages to read past. */
const closedFillers = (count: number): ListedIssue[] =>
  Array.from({ length: count }, (_, index) =>
    listedIssue({
      ...{ number: 100 + index, title: `Maturity review due: pad-${index}@1.0.0 (7-day)` },
      ...{ state: "closed", closed_at: "2026-10-01T00:00:00Z" },
    })
  );

describe("validate", () => {
  it("returns no problem for the committed list and for a recorded review", () => {
    const committed: unknown = JSON.parse(readFileSync(SCRIPT.replace(/mjs$/, "json"), "utf8"));

    expect(validate(committed)).toEqual([]);
    expect(validate(one(pkg({ reviews: review("2026-10-10") })), "2026-10-10")).toEqual([]);
  });

  it.each([
    ["no entries array", { items: [] }, "the list has no `entries` array"],
    ["an unknown kind", one({ kind: "module" }), "entry 0: missing or malformed kind"],
    [
      "a missing field",
      one(pkg({ published: undefined })),
      "entry 0: missing or malformed published",
    ],
    ["an impossible date", one(dated({ due: "2026-02-30" })), "entry 0: missing or malformed due"],
    ["an underived milestone", one(pkg({ milestones: {} })), "is undefined, derived 2026-10-09"],
    [
      "an early review with no early field",
      one(pkg({ reviews: review("2026-10-08") })),
      "dated 2026-10-08, before",
    ],
    ["an unknown outcome", one(pkg({ reviews: review("2026-10-09", "ok") })), "needs a date"],
    ["no such milestone", one(dated({ reviews: review("2026-10-28") })), "unknown milestone"],
    ["a duplicate id", { entries: [pkg(), pkg()] }, "entry 1: duplicate id left-pad@1.3.1"],
    [
      "a review dated after the day it runs",
      one(pkg({ reviews: review("2026-10-10") })),
      "left-pad@1.3.1: review maturity dated 2026-10-10, after today 2026-10-09",
    ],
    [
      "an early review more than 2 days early, even with its reason",
      one(pkg({ reviews: earlyReview("2026-10-06") })),
      "left-pad@1.3.1: review maturity dated 2026-10-06 is 3 days before 2026-10-09; " +
        "an early review may be at most 2 days early",
    ],
    [
      "an early review with an empty reason",
      one(pkg({ reviews: earlyReview("2026-10-08", "") })),
      "left-pad@1.3.1: review maturity has an early field without a non-empty reason",
    ],
    [
      "an early review with a blank reason",
      one(pkg({ reviews: earlyReview("2026-10-08", "   ") })),
      "left-pad@1.3.1: review maturity has an early field without a non-empty reason",
    ],
    [
      "an early field that holds no reason object",
      one(
        pkg({
          reviews: { maturity: { date: "2026-10-08", outcome: "clean", note: "", early: true } },
        })
      ),
      "left-pad@1.3.1: review maturity has an early field without a non-empty reason",
    ],
    [
      "an early field on a review that is not early",
      one(pkg({ reviews: earlyReview("2026-10-09") })),
      "left-pad@1.3.1: review maturity dated 2026-10-09 has an early field, but is not before " +
        "2026-10-09",
    ],
  ])("returns a problem for %s", (_case, list, problem) => {
    expect(validate(list, MATURITY_DAY).join("\n")).toContain(problem);
  });

  it.each([
    ["1 day", "2026-10-08"],
    ["2 days", "2026-10-07"],
  ])("returns no problem for a review recorded %s early with its reason", (_case, date) => {
    expect(validate(one(pkg({ reviews: earlyReview(date) })), date)).toEqual([]);
  });

  it("returns only the date problem for an early review dated after the day it runs", () => {
    const list = one(pkg({ reviews: earlyReview("2026-10-08") }));

    expect(validate(list, "2026-10-07")).toEqual([
      "left-pad@1.3.1: review maturity dated 2026-10-08, after today 2026-10-07",
    ]);
  });

  it("measures the day it runs from the real UTC date when no today is given", () => {
    const problems = validate(one(pkg({ reviews: review("2999-01-01") })));

    expect(problems.join("\n")).toContain("review maturity dated 2999-01-01, after today ");
  });

  it("returns a problem for an impossible today", () => {
    expect(validate(one(pkg()), "2026-10-9")).toEqual(["today 2026-10-9 is not a YYYY-MM-DD date"]);
  });
});

describe("dueToday", () => {
  it.each([
    ["the 7-day review on the maturity day", one(pkg()), "2026-10-09", [["maturity", 0]]],
    [
      "the 7-day review 3 days overdue between the two",
      one(pkg()),
      "2026-10-12",
      [["maturity", 3]],
    ],
    [
      "both unrecorded reviews on the two-week day",
      one(pkg()),
      "2026-10-16",
      [
        ["maturity", 7],
        ["final", 0],
      ],
    ],
    [
      "only the unrecorded review once the other is recorded",
      one(pkg({ reviews: review("2026-10-09") })),
      "2026-10-16",
      [["final", 0]],
    ],
    ["nothing before the maturity day", one(pkg()), "2026-10-08", []],
    ["nothing once both are recorded", one(pkg({ reviews: BOTH_REVIEWED })), "2026-10-30", []],
    [
      "nothing on the maturity day once the 7-day review is recorded early",
      one(pkg({ reviews: earlyReview("2026-10-08") })),
      "2026-10-09",
      [],
    ],
    [
      "the 14-day review on its day after the 7-day one was recorded early",
      one(pkg({ reviews: earlyReview("2026-10-08") })),
      "2026-10-16",
      [["final", 0]],
    ],
    ["a date entry on its due day", one(dated()), "2026-10-28", [["due", 0]]],
    ["a date entry past its due day", one(dated()), "2026-11-02", [["due", 5]]],
  ])("returns %s", (_case, list, today, due) => {
    const found = dueToday(list, today).map(({ milestone, overdueDays }) => [
      milestone,
      overdueDays,
    ]);

    expect(found).toEqual(due);
  });
});

describe("--check", () => {
  it("exits 0 on a valid list whose reviews are at most 3 days overdue", () => {
    expect(check("2026-10-12")).toEqual({
      exitCode: 0,
      messages: ["2 entries, all valid"],
    });
  });

  it("exits 1 naming a review 4 days overdue", () => {
    expect(check("2026-10-13")).toEqual({
      exitCode: 1,
      messages: [
        "left-pad@1.3.1: review maturity was due 2026-10-09, 4 days ago, and is not recorded",
      ],
    });
  });

  it("exits 1 naming every review more than 3 days overdue, and no recorded one", () => {
    const entries = [pkg({ reviews: review("2026-10-09") }), dated()];
    writeFileSync(file, JSON.stringify({ entries }));

    expect(check("2026-11-02")).toEqual({
      exitCode: 1,
      messages: [
        "left-pad@1.3.1: review final was due 2026-10-16, 17 days ago, and is not recorded",
        "node-26: review due was due 2026-10-28, 5 days ago, and is not recorded",
      ],
    });
  });

  it("measures the overdue days from the real UTC date without --today", () => {
    const milestones = { maturity: "2020-01-08", final: "2020-01-15" };
    const old = pkg({ published: "2020-01-01T00:00:00.000Z", milestones });
    writeFileSync(file, JSON.stringify({ entries: [old] }));

    const outcome = runCli(["--check"], { file });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.messages.join("\n")).toContain("review maturity was due 2020-01-08");
  });

  it("exits 1 naming a review dated after --today", () => {
    writeFileSync(file, JSON.stringify({ entries: [pkg({ reviews: review("2026-10-10") })] }));

    expect(check("2026-10-09")).toEqual({
      exitCode: 1,
      messages: ["left-pad@1.3.1: review maturity dated 2026-10-10, after today 2026-10-09"],
    });
  });

  it("exits 1 naming a review dated after the real UTC date without --today", () => {
    writeFileSync(file, JSON.stringify({ entries: [pkg({ reviews: review("2999-01-01") })] }));

    const outcome = runCli(["--check"], { file });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.messages.join("\n")).toContain("review maturity dated 2999-01-01, after today ");
  });

  it("exits 1 naming each problem of an invalid list", () => {
    writeFileSync(file, JSON.stringify({ entries: [{ kind: "module" }, dated({ due: "soon" })] }));

    expect(runCli(["--check"], { file })).toEqual({
      exitCode: 1,
      messages: ["entry 0: missing or malformed kind", "entry 1: missing or malformed due"],
    });
  });

  it.each([
    ["an unreadable list", ["--check"], "/nonexistent/list.json", "list.json is unreadable"],
    ["an unknown flag", ["--check", "--sideways"], undefined, "usage:"],
    ["an impossible --today", ["--check", "--today", "2026-10-9"], undefined, "not a YYYY-MM-DD"],
    ["no mode", [], undefined, "usage:"],
  ])("exits 1 on %s", (_case, argv, missing, cause) => {
    const outcome = runCli(argv, { file: missing ?? file });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.messages.join("\n")).toContain(cause);
  });
});

describe("planReminders", () => {
  it.each([
    ["opens the issue at the first firing", "2026-10-09", [], { action: "open", title: TITLE }],
    [
      "comments while the issue is open",
      "2026-10-09",
      issueIn("open"),
      { action: "comment", number: 7, body: "Still open on 2026-10-09." },
    ],
    [
      "comments with the days overdue on a later day",
      "2026-10-10",
      issueIn("open"),
      {
        action: "comment",
        number: 7,
        body: "Still open on 2026-10-10; due 2026-10-09, 1 day overdue.",
      },
    ],
    [
      "skips the issue closed earlier the same day",
      "2026-10-10",
      issueIn("closed", "2026-10-10T14:00:00Z"),
      { action: "skip", number: 7 },
    ],
    [
      "reopens the issue closed on an earlier day",
      "2026-10-11",
      CLOSED_EARLIER,
      { action: "reopen", title: TITLE, number: 7 },
    ],
  ])("%s", (_case, today, issues, action) => {
    expect(planReminders(one(pkg()), today, issues)).toMatchObject([action]);
  });

  it.each([
    ["before the milestone day", one(pkg()), "2026-10-08"],
    ["once the review is recorded", one(pkg({ reviews: review("2026-10-09") })), "2026-10-12"],
  ])("plans nothing %s, even with the issue open", (_case, list, today) => {
    expect(planReminders(list, today, issueIn("open"))).toEqual([]);
  });

  it("tells in the opened issue how to record the review and close it, and no lateness", () => {
    const body = String(planReminders(one(pkg()), "2026-10-09", [])[0]?.body);

    expect(body).toContain("then close this issue");
    expect(body).not.toContain("overdue");
  });

  it("names the milestone date and the days overdue in an issue opened late", () => {
    const body = String(planReminders(one(pkg()), "2026-10-12", [])[0]?.body);

    expect(body).toContain("This review was due 2026-10-09 and is 3 days overdue.");
  });

  it("tells in the reopened issue how long the review went unrecorded and how to record it", () => {
    const body = String(planReminders(one(pkg()), "2026-10-11", CLOSED_EARLIER)[0]?.body);

    expect(body).toContain("still not recorded 2 days after its milestone, 2026-10-09");
    expect(body).toContain("then close this issue");
  });
});

describe("--remind", () => {
  it.each([
    ["an impossible --today", ["--remind", "--today", "2026-10-9"], {}, "not a YYYY-MM-DD date"],
    ["an unknown flag", ["--remind", "--sideways"], {}, "--sideways"],
    ["no GITHUB_TOKEN", ["--remind"], { env: { GITHUB_REPOSITORY: "o/r" } }, "GITHUB_TOKEN"],
    ["no GITHUB_REPOSITORY", ["--remind"], { env: { GITHUB_TOKEN: "t" } }, "GITHUB_REPOSITORY"],
  ])("exits 1 on %s, calling no API", async (_case, argv, io: Io, cause) => {
    const outcome = await runRemind(argv, { file, ...io, fetchImpl: github({}) });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.messages.join("\n")).toContain(cause);
    expect(calls).toEqual([]);
  });

  it.each([
    ["the planned open on a milestone day", "2026-10-09", [`open: ${TITLE}`]],
    ["the planned open of a review past its milestone", "2026-10-10", [`open: ${TITLE}`]],
    ["nothing before any milestone", "2026-10-08", []],
  ])("prints %s in a dry run, calling no API", async (_case, today, messages) => {
    const argv = ["--remind", "--dry-run", "--today", today];

    const outcome = await runRemind(argv, { env: {}, file, fetchImpl: github({}) });

    expect(outcome).toEqual({ exitCode: 0, messages });
    expect(calls).toEqual([]);
  });

  it("exits 1 naming a review dated after --today, calling no API", async () => {
    writeFileSync(file, JSON.stringify({ entries: [pkg({ reviews: review("2026-10-10") })] }));

    const outcome = await remindOn("2026-10-09", {});

    expect(outcome).toEqual({
      exitCode: 1,
      messages: ["left-pad@1.3.1: review maturity dated 2026-10-10, after today 2026-10-09"],
    });
    expect(calls).toEqual([]);
  });

  it("exits 0 after the listing alone on a day with no review due and no issue to close", async () => {
    const outcome = await remindOn("2026-10-08", listed([]));

    expect(outcome).toEqual({ exitCode: 0, messages: [] });
    expect(calls).toEqual([LIST_QUERY]);
  });

  it("creates the missing label, then opens the issue carrying it", async () => {
    const outcome = await remind({
      ...listed([]),
      "POST /labels": CREATED,
      "POST /issues": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`open: ${TITLE}`] });
    expect(calls).toEqual([
      LIST_QUERY,
      ...["GET /labels/maturity-review", "POST /labels", "POST /issues", "with the label"],
    ]);
  });

  it("lists every issue of the label with no since on a day two reviews are due", async () => {
    const outcome = await remindOn("2026-10-16", {
      ...listed([]),
      "GET /labels/maturity-review": { status: 200 },
      "POST /issues": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`open: ${TITLE}`, `open: ${FINAL_TITLE}`] });
    expect(calls[0]).toBe(LIST_QUERY);
  });

  it("comments on the open issue, ignoring a pull request with the same title", async () => {
    const pull = { number: 3, title: TITLE, state: "closed", closed_at: null, pull_request: {} };

    const outcome = await remind({
      ...listed([pull, ...issueIn("open")]),
      "POST /issues/7/comments": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`comment #7: ${TITLE}`] });
    expect(calls.slice(1)).toEqual(["POST /issues/7/comments"]);
  });

  it("calls nothing past the list for an issue closed earlier the same day", async () => {
    const outcome = await remind(listed(issueIn("closed", "2026-10-09T15:00:00Z")));

    expect(outcome).toEqual({ exitCode: 0, messages: [`skip #7: ${TITLE}`] });
    expect(calls).toEqual([LIST_QUERY]);
  });

  it("reopens the issue closed on an earlier day, then comments on it", async () => {
    const outcome = await remindOn("2026-10-11", {
      ...listed(CLOSED_EARLIER),
      "PATCH /issues/7": { status: 200 },
      "POST /issues/7/comments": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`reopen #7: ${TITLE}`] });
    expect(calls).toEqual([
      LIST_QUERY,
      ...["PATCH /issues/7", "reopening it", "POST /issues/7/comments"],
    ]);
  });

  it.each([
    ["an error status", { status: 500, body: "boom" }, 'GET /issues answered 500: "boom"'],
    ["a page that holds no list", { status: 200, body: {} }, "GET /issues: no list"],
    [
      "a full page on every page it may read",
      { status: 200, body: Array(100).fill({}) },
      "GET /issues: more than 50 pages of 100 issues",
    ],
  ])("exits 1 when the API answers %s", async (_case, reply, cause) => {
    const outcome = await remind({ "GET /issues": reply });

    expect(outcome.exitCode).toBe(1);
    expect(outcome.messages.join("\n")).toContain(cause);
  });
});

describe("planReminders, the issue that belongs to a review", () => {
  it("closes an open issue whose title names no review of the list, saying only that no review bears its title and no marker names one", () => {
    const orphan = listedIssue({
      number: 866,
      title: "Maturity review due: path-scurry@3.0.0 (14-day)",
    });

    const actions = planReminders(one(pkg()), "2026-10-08", [orphan]);

    expect(actions).toEqual([
      {
        action: "close",
        title: "Maturity review due: path-scurry@3.0.0 (14-day)",
        number: 866,
        body:
          "Closed on 2026-10-08: no review of `scripts/testing/maturity-watchlist.json` bears " +
          "this title, and this issue carries no marker that names one.",
        patch: { state: "closed" },
      },
    ]);
  });

  it("closes an open issue whose marker names a review no entry of the list has, saying only that no entry has that review", () => {
    const orphan = listedIssue({
      number: 12,
      title: "Maturity review due: right-pad@2.0.0 (7-day)",
      body: marked("right-pad@2.0.0 maturity"),
    });

    const actions = planReminders(one(pkg()), "2026-10-08", [orphan]);

    expect(actions).toEqual([
      {
        action: "close",
        title: "Maturity review due: right-pad@2.0.0 (7-day)",
        number: 12,
        body:
          "Closed on 2026-10-08: no entry of `scripts/testing/maturity-watchlist.json` has the " +
          "review `right-pad@2.0.0 maturity` that this issue's marker names.",
        patch: { state: "closed" },
      },
    ]);
  });

  it("keeps one issue for a retitled entry, commenting on its marked issue under the new title", () => {
    const issue = listedIssue({ number: 9, title: "Node 26", body: marked("node-26 due") });

    const actions = planReminders(one(dated({ title: "Node 26 LTS" })), "2026-10-28", [issue]);

    expect(actions).toEqual([
      {
        action: "comment",
        title: "Node 26 LTS",
        number: 9,
        body: "Still open on 2026-10-28.",
        patch: { title: "Node 26 LTS" },
      },
    ]);
  });

  it("reopens the marked issue of a retitled entry under the new title", () => {
    const issue = listedIssue({
      ...{ number: 9, title: "Node 26", body: marked("node-26 due") },
      ...{ state: "closed", closed_at: "2026-10-28T15:00:00Z" },
    });

    const actions = planReminders(one(dated({ title: "Node 26 LTS" })), "2026-10-29", [issue]);

    expect(actions).toMatchObject([
      {
        action: "reopen",
        title: "Node 26 LTS",
        number: 9,
        patch: { state: "open", title: "Node 26 LTS" },
      },
    ]);
  });

  it("marks and comments on the open issue with no marker that bears a due review's title, not on a closed one with that title", () => {
    const title = "Storybook 11 stable?";
    const entry = dated({ id: "storybook-11-dep0205", title, due: "2026-12-01" });
    const closedOne = listedIssue({
      ...{ number: 967, title, state: "closed" },
      closed_at: "2026-12-03T00:54:05Z",
    });
    const openOne = listedIssue({ number: 1018, title });

    const actions = planReminders(one(entry), "2026-12-04", [closedOne, openOne]);

    expect(actions).toEqual([
      {
        action: "mark",
        title,
        number: 1018,
        patch: { body: "<!-- maturity-watchlist: storybook-11-dep0205 due -->" },
      },
      {
        action: "comment",
        title,
        number: 1018,
        body: "Still open on 2026-12-04; due 2026-12-01, 3 days overdue.",
      },
    ]);
  });

  it("marks, and does not close, an open issue with no marker that bears the title of a review not due yet", () => {
    const fourteenDay = listedIssue({ number: 8, title: FINAL_TITLE });

    const actions = planReminders(one(pkg()), "2026-10-09", [fourteenDay]);

    expect(actions.map(({ action, number }) => [action, number])).toEqual([
      ["mark", 8],
      ["open", undefined],
    ]);
  });

  it("ties an issue by its marker, never by a title another review of the list bears", () => {
    const finalIssue = listedIssue({
      number: 8,
      title: TITLE,
      body: marked("left-pad@1.3.1 final"),
    });

    const actions = planReminders(one(pkg()), "2026-10-09", [finalIssue]);

    expect(actions.map(({ action, number }) => [action, number])).toEqual([["open", undefined]]);
  });

  it("writes into the opened issue the marker that ties it to its review", () => {
    const body = String(planReminders(one(pkg()), "2026-10-09", [])[0]?.body);

    expect(body).toContain("\n\n<!-- maturity-watchlist: left-pad@1.3.1 maturity -->");
  });
});

describe("--remind, the listing of every issue of the label", () => {
  it("comments on the open issue of a review whose due date moved past the issue's last update, and opens no second one", async () => {
    const title = "Storybook 11 stable?";
    const moved = dated({ id: "storybook-11-dep0205", title, due: "2026-12-01" });
    writeFileSync(file, JSON.stringify({ entries: [moved] }));
    const opened = listedIssue({
      ...{ number: 967, title, body: marked("storybook-11-dep0205 due") },
      updated_at: "2026-11-25T02:37:10Z",
    });

    const outcome = await remindListing("2026-12-01", [opened], {
      "GET /labels/maturity-review": { status: 200 },
      "POST /issues": CREATED,
      "POST /issues/967/comments": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`comment #967: ${title}`] });
  });

  it("reads the listing page by page and comments on an open issue past the first 100", async () => {
    const issue = listedIssue({ body: marked("left-pad@1.3.1 maturity") });

    const outcome = await remindListing("2026-10-09", [...closedFillers(150), issue], {
      "POST /issues/7/comments": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`comment #7: ${TITLE}`] });
    expect(calls.slice(0, 3)).toEqual([
      LIST_QUERY,
      "GET /issues?labels=maturity-review&state=all&per_page=100&page=2",
      "POST /issues/7/comments",
    ]);
  });

  it("closes an open issue no review of the list owns on a day no review is due, closing it before it comments", async () => {
    const title = "Maturity review due: path-scurry@3.0.0 (14-day)";

    const outcome = await remindListing("2026-10-08", [listedIssue({ number: 866, title })], {
      "POST /issues/866/comments": CREATED,
      "PATCH /issues/866": { status: 200 },
    });

    expect(outcome).toEqual({ exitCode: 0, messages: [`close #866: ${title}`] });
    expect(calls).toEqual([LIST_QUERY, "PATCH /issues/866", "POST /issues/866/comments"]);
  });

  it("exits 1 and posts no closing comment when the request that closes the issue fails", async () => {
    const title = "Maturity review due: path-scurry@3.0.0 (14-day)";

    const outcome = await remindListing("2026-10-08", [listedIssue({ number: 866, title })], {
      "POST /issues/866/comments": CREATED,
      "PATCH /issues/866": { status: 502, body: "Bad Gateway" },
    });

    expect(outcome.exitCode).toBe(1);
    expect(calls).toEqual([LIST_QUERY, "PATCH /issues/866"]);
  });

  it("exits 1 with the issue already closed when its closing comment fails", async () => {
    const title = "Maturity review due: path-scurry@3.0.0 (14-day)";

    const outcome = await remindListing("2026-10-08", [listedIssue({ number: 866, title })], {
      "POST /issues/866/comments": { status: 502, body: "Bad Gateway" },
      "PATCH /issues/866": { status: 200 },
    });

    expect(outcome.exitCode).toBe(1);
    expect(calls).toEqual([LIST_QUERY, "PATCH /issues/866", "POST /issues/866/comments"]);
  });

  it("renames the issue of a retitled entry before it comments on it", async () => {
    writeFileSync(file, JSON.stringify({ entries: [dated({ title: "Node 26 LTS" })] }));
    const issue = listedIssue({
      ...{ number: 9, title: "Node 26", body: marked("node-26 due") },
      updated_at: "2026-10-28T13:00:00Z",
    });

    const outcome = await remindListing("2026-10-28", [issue], {
      "PATCH /issues/9": { status: 200 },
      "POST /issues/9/comments": CREATED,
    });

    expect(outcome).toEqual({ exitCode: 0, messages: ["comment #9: Node 26 LTS"] });
    expect(calls).toEqual([LIST_QUERY, "PATCH /issues/9", "POST /issues/9/comments"]);
  });
});

describe("validate, the id an issue's marker carries", () => {
  it.each([
    ["`-->`", "a --> b"],
    ["`--!>`", "a --!> b"],
    ["a line break", "a\nb"],
    ["a carriage return", "a\rb"],
  ])("returns the problem of an entry id that contains %s", (_case, id) => {
    expect(validate(one(dated({ id })), MATURITY_DAY)).toEqual([
      `entry 0: id ${JSON.stringify(id)} contains \`-->\`, \`--!>\` or a line break, which ` +
        "ends the marker of its issue early",
    ]);
  });

  it.each(["a -- b", "a -> b", "a !> b", "a --! > b"])(
    "returns no problem for the entry id %j, which closes no comment",
    (id) => {
      expect(validate(one(dated({ id })), MATURITY_DAY)).toEqual([]);
    }
  );
});

describe("planReminders, the marker written into an issue that bears a review's title", () => {
  it("returns the marking of an open issue with no marker that bears the title of a review not due yet", () => {
    const fourteenDay = listedIssue({ number: 8, title: FINAL_TITLE, body: "Due soon." });

    const actions = planReminders(one(pkg()), "2026-10-08", [fourteenDay]);

    expect(actions).toEqual([
      {
        action: "mark",
        title: FINAL_TITLE,
        number: 8,
        patch: { body: "Due soon.\n\n<!-- maturity-watchlist: left-pad@1.3.1 final -->" },
      },
    ]);
  });

  it("returns a reopening that writes the marker into the closed issue with no marker of a review still unrecorded", () => {
    const closed = listedIssue({
      ...{ body: "Due soon.", state: "closed" },
      closed_at: "2026-10-09T14:00:00Z",
    });

    const actions = planReminders(one(pkg()), "2026-10-11", [closed]);

    expect(actions).toMatchObject([
      {
        action: "reopen",
        number: 7,
        patch: {
          state: "open",
          body: "Due soon.\n\n<!-- maturity-watchlist: left-pad@1.3.1 maturity -->",
        },
      },
    ]);
  });
});

describe("planReminders, the issue a review acts on", () => {
  it("returns the reopening of the issue closed last when two closed issues belong to one review", () => {
    const closedIssue = (number: number, closedAt: string) =>
      listedIssue({
        ...{ number, body: marked("left-pad@1.3.1 maturity") },
        ...{ state: "closed", closed_at: closedAt },
      });
    const issues = [closedIssue(9, "2026-10-09T18:00:00Z"), closedIssue(5, "2026-10-10T09:00:00Z")];

    const actions = planReminders(one(pkg()), "2026-10-11", issues);

    expect(actions.map(({ action, number }) => [action, number])).toEqual([["reopen", 5]]);
  });
});

describe("planReminders, an issue of the label the reminder did not open", () => {
  it.each([
    ["a person", PERSON, "octocat"],
    ["another bot", { login: "dependabot[bot]", type: "Bot" }, "dependabot[bot]"],
    ["an author the listing does not name", null, "an unnamed author"],
  ])(
    "returns only the line that leaves alone an open issue of the label opened by %s",
    (_case, user, author) => {
      const theirs = listedIssue({ number: 50, title: "Watch our own releases", user });

      const actions = planReminders(one(pkg()), "2026-10-08", [theirs]);

      expect(actions).toEqual([
        {
          action: "leave",
          title: "Watch our own releases",
          number: 50,
          why: `opened by ${author}, not by the reminder, so it is left alone`,
        },
      ]);
    }
  );

  it("returns an opening for a due review whose title only a person's issue bears", () => {
    const theirs = listedIssue({ number: 50, title: TITLE, user: PERSON });

    const actions = planReminders(one(pkg()), "2026-10-09", [theirs]);

    expect(actions.map(({ action, number }) => [action, number])).toEqual([
      ["leave", 50],
      ["open", undefined],
    ]);
  });
});

describe("--remind, the issues the reminder acts on", () => {
  it("keeps open, and retitles on its due day, an issue with no marker whose entry's title is edited after a firing marked it", async () => {
    const title = "Storybook 11 stable?";
    const edited = "Storybook 11 stable? Move the Storybook family";
    const listing = (entryTitle: string) =>
      JSON.stringify({
        entries: [dated({ id: "storybook-11-dep0205", title: entryTitle, due: "2026-12-08" })],
      });
    const issue = listedIssue({ number: 1018, title, body: "Due 2026-12-08." });
    const fetchImpl = githubKeeping([issue], {
      "PATCH /issues/1018": { status: 200 },
      "POST /issues/1018/comments": CREATED,
    });
    const fire = (today: string) =>
      runRemind(["--remind", "--today", today], { env: ENV, file, fetchImpl });
    writeFileSync(file, listing(title));

    const marking = await fire("2026-12-04");
    writeFileSync(file, listing(edited));
    const beforeDue = await fire("2026-12-05");
    const onDue = await fire("2026-12-08");

    expect([marking, beforeDue, onDue]).toEqual([
      { exitCode: 0, messages: [`mark #1018: ${title}`] },
      { exitCode: 0, messages: [] },
      { exitCode: 0, messages: [`comment #1018: ${edited}`] },
    ]);
    expect([issue.state, issue.title]).toEqual(["open", edited]);
  });

  it("prints the line that leaves alone a person's open issue of the label, calling nothing past the listing", async () => {
    const theirs = listedIssue({ number: 50, title: "Watch our own releases", user: PERSON });

    const outcome = await remindListing("2026-10-08", [theirs]);

    expect(outcome).toEqual({
      exitCode: 0,
      messages: [
        "leave #50: Watch our own releases (opened by octocat, not by the reminder, so it is " +
          "left alone)",
      ],
    });
    expect(calls).toEqual([LIST_QUERY]);
  });

  it.each([
    ["an error status", { status: 502, body: "Bad Gateway" }],
    ["a reply that holds no list", { status: 200, body: { message: "Server Error" } }],
    ["a rate limit", { status: 403, body: { message: "API rate limit exceeded" } }],
    ["a secondary rate limit", { status: 429, body: { message: "secondary rate limit" } }],
  ])(
    "exits 1 and closes, comments on and opens nothing when page 2 of the listing answers %s",
    async (_case, reply) => {
      const firstPage = [
        ...closedFillers(98),
        listedIssue({ body: marked("left-pad@1.3.1 maturity") }),
        listedIssue({ number: 866, title: "Maturity review due: path-scurry@3.0.0 (14-day)" }),
      ];
      const fetchImpl = listingFailingOnPage2(firstPage, reply, {
        "GET /labels/maturity-review": { status: 200 },
        "POST /issues": CREATED,
        "POST /issues/7/comments": CREATED,
        "POST /issues/866/comments": CREATED,
        "PATCH /issues/866": { status: 200 },
      });

      const outcome = await runRemind(["--remind", "--today", "2026-10-16"], {
        env: ENV,
        file,
        fetchImpl,
      });

      expect(outcome.exitCode).toBe(1);
      expect(calls).toEqual([
        LIST_QUERY,
        "GET /issues?labels=maturity-review&state=all&per_page=100&page=2",
      ]);
    }
  );
});
