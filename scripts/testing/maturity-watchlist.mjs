// @ts-check
/**
 * @file maturity-watchlist.mjs
 * @description Reads `scripts/testing/maturity-watchlist.json`: package versions that entered the
 *   tree inside the 7-day maturity buffer, reviewed 7 and 14 days after publication, and dated
 *   milestones. `validate` names every reason the list cannot be trusted, and `dueToday` the reviews
 *   due on or before a date and not recorded yet. A review is dated the day it is written, so never
 *   after the day the list is read. It may precede its milestone by at most `EARLY_DAYS`, and only
 *   when it carries `early: { reason }`: the exception and its reason stay in the list itself. An
 *   early review counts as recorded, and the entry's later milestone stays due. `--check`, the CI
 *   step, exits 0 on a valid list whose reviews are at most 3 days overdue, or 1 naming each cause.
 *   `--remind`, the scheduled workflow, lists every issue of its label whatever its last update and
 *   acts only on the ones the workflow's bot opened: an issue any other author opened is left alone,
 *   with one line in the run's output. It opens one issue per due review, or comments on it while it
 *   stays open; closing it cancels the rest of that day, and a review still unrecorded on a later
 *   day reopens the same issue. An issue belongs to the review its body's marker names (the entry's
 *   id and the milestone), so it follows a retitled entry and takes the new title; an issue with no
 *   marker belongs to the review whose title it bears, and gets that review's marker at the firing
 *   that finds it open or reopens it. An open issue that belongs to no review of the list is closed
 *   with a comment that states why. `--dry-run` calls no API, so it plans as if no issue existed;
 *   `--today YYYY-MM-DD` replaces the UTC date in both modes, including the day reviews are
 *   measured against.
 * @layer infrastructure
 */
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const LIST_FILE = fileURLToPath(new URL("./maturity-watchlist.json", import.meta.url));
const DAY_MS = 86_400_000;
const LABEL = "maturity-review";
/** Issues per page of the listing, the most GitHub returns in one page. */
const PER_PAGE = 100;
/**
 * Pages the listing reads before it refuses: far above the label's issues, so a listing that
 * reaches it is one the API never ends, and the run fails naming it instead of looping.
 */
const MAX_PAGES = 50;
/** The marker an opened issue's body carries; its key is the entry's id and the milestone. */
const MARKER = /<!-- maturity-watchlist: (.+?) -->/;
/**
 * What ends a marker before its key does: either close of an HTML comment, `-->` or `--!>` (the
 * comment end bang state of https://html.spec.whatwg.org/multipage/parsing.html#comment-end-bang-state),
 * or a line `MARKER` cannot cross.
 */
const MARKER_BREAK = /--!?>|[\r\n]/;
/**
 * The author the issue listing gives every issue the reminder opens, since the workflow's
 * `GITHUB_TOKEN` acts as this bot; an issue of the label by any other author is left alone.
 */
const REMINDER_AUTHOR = { login: "github-actions[bot]", type: "Bot" };
const USAGE =
  "usage: node scripts/testing/maturity-watchlist.mjs --check [--today YYYY-MM-DD] | " +
  "--remind [--dry-run] [--today YYYY-MM-DD]";
const FLAG = /** @type {const} */ ({ type: "boolean" });
const DATE = /** @type {const} */ ({ type: "string" });
const CHECK_OPTIONS = { check: FLAG, today: DATE };
const REMIND_OPTIONS = { remind: FLAG, "dry-run": FLAG, today: DATE };
/** Days past its milestone an unrecorded review may stay before `--check` fails. */
const GRACE_DAYS = 3;
/** Days a review with an early reason may precede its milestone; the Maintainer set it on 2026-10-05. */
const EARLY_DAYS = 2;
/** Days from publication to each package milestone. @type {Record<string, number>} */
const MILESTONE_DAYS = { maturity: 7, final: 14 };
const OUTCOMES = ["clean", "flagged"];

/**
 * A recorded review: `date` is the day it was written; `early` is present only when that day
 * precedes the milestone, and its `reason` says why the review could not wait for it.
 * @typedef {{ date: string, outcome: string, note: string, early?: { reason: string } }} Review
 * @typedef {{ kind: string, name: string, version: string, published: string, members?: string[],
 *   entered: { date: string, commit: string, pr: number }, milestones: Record<string, string>,
 *   id: string, title: string, due: string, refs: string[], reviews: Record<string, Review> }} Entry
 * @typedef {{ entries: Entry[] }} List
 * @typedef {{ entry: Entry, milestone: string, date: string, overdueDays: number }} Due
 * @typedef {{ login: string, type: string }} Author
 * @typedef {{ number: number, title: string, state: string, closed_at: string | null,
 *   body?: string | null, user?: Author | null }} Issue
 * @typedef {{ action: string, title: string, number?: number, body?: string,
 *   patch?: Record<string, string>, why?: string }} Action
 * @typedef {{ key: string, title: string }} ReviewTie What ties an issue to one review: the key
 *   its marker names, or, for an issue with no marker, its exact title.
 * @typedef {{ exitCode: number, messages: string[] }} Outcome
 * @typedef {(method: string, path: string, body?: object, absentOk?: boolean) => Promise<Response>} Call
 */

/** @type {(v: unknown) => v is string} */
const text = (v) => typeof v === "string" && v.length > 0;
/** @type {(v: unknown) => v is Record<string, unknown>} */
const record = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** @type {(v: unknown) => Record<string, unknown>} */
const fieldsOf = (v) => (record(v) ? v : {});
/** @type {(v: unknown) => v is string[]} */
const texts = (v) => Array.isArray(v) && v.length > 0 && v.every(text);
/** A date that round-trips: V8 reads `2026-02-30` as March 2 and `2026-10-9` as a date. */
/** @type {(v: unknown) => v is string} */
const day = (v) => text(v) && new Date(Date.parse(v) || 0).toISOString().slice(0, 10) === v;
/** @type {(instant: string, days: number) => string} */
const addDays = (instant, days) =>
  new Date((Math.floor(Date.parse(instant) / DAY_MS) + days) * DAY_MS).toISOString().slice(0, 10);
/** @type {(from: string, to: string) => number} */
const daysBetween = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);
/** @type {(count: number) => string} */
const daysText = (count) => `${count} day${count === 1 ? "" : "s"}`;
/** @type {(error: unknown) => string} */
const reason = (error) => (error instanceof Error ? error.message : String(error));
/** @type {(message: string) => Outcome} */
const refuse = (message) => ({ exitCode: 1, messages: [message] });
/** The current UTC day, the `today` of `validate` and of both modes unless one is given. */
/** @type {() => string} */
const utcToday = () => new Date().toISOString().slice(0, 10);

/** @type {Record<string, Record<string, (v: unknown) => boolean>>} */
const SHAPES = {
  package: {
    name: text,
    version: text,
    published: (v) => !Number.isNaN(Date.parse(String(v))),
    members: (v) => v === undefined || texts(v),
    entered: (v) => record(v) && day(v.date) && text(v.commit) && Number.isInteger(v.pr),
    milestones: record,
    reviews: record,
  },
  date: { id: text, title: text, due: day, refs: texts, reviews: record },
};

/** @type {(entry: Entry) => string} */
const idOf = (entry) => (entry.kind === "package" ? `${entry.name}@${entry.version}` : entry.id);
/** @type {(entry: Entry) => Record<string, string | undefined>} */
const milestonesOf = ({ kind, due, milestones }) =>
  kind === "date" ? { due } : { maturity: milestones.maturity, final: milestones.final };
/** The key of one review: the entry's id, which a new title leaves alone, and the milestone. */
/** @type {(entry: Entry, milestone: string) => string} */
const keyOf = (entry, milestone) => `${idOf(entry)} ${milestone}`;
/** @type {(entry: Entry, milestone: string) => string} */
const titleOf = (entry, milestone) =>
  entry.kind === "date"
    ? entry.title
    : `Maturity review due: ${idOf(entry)} (${MILESTONE_DAYS[milestone]}-day)`;
/** @type {(key: string) => string} */
const markerOf = (key) => `<!-- maturity-watchlist: ${key} -->`;
/** The key an issue's marker names, or `undefined` for an issue whose body carries none. */
/** @type {(issue: Issue) => string | undefined} */
const markedKey = ({ body }) => (typeof body === "string" ? MARKER.exec(body)?.[1] : undefined);
/**
 * @description An issue's body with a review's marker written after what it holds.
 * @param {Issue} issue - The issue, whose body may be empty.
 * @param {string} key - The review's key, which the marker names.
 * @returns {string} The body the issue takes.
 */
const bodyMarked = (issue, key) =>
  text(issue.body) ? `${issue.body}\n\n${markerOf(key)}` : markerOf(key);
/**
 * @description Whether the reminder opened an issue: the listing gives its author the workflow
 *   bot's login and type alike. An issue with no author is not the reminder's.
 * @param {Issue} issue - An issue of the label.
 * @returns {boolean} True only for an issue the workflow's bot opened.
 */
const openedByReminder = (issue) =>
  issue.user?.login === REMINDER_AUTHOR.login && issue.user.type === REMINDER_AUTHOR.type;
/**
 * @description Every review of the list, due or not, with what ties an issue to it.
 * @param {List} list - A list `validate` accepts.
 * @returns {ReviewTie[]} One per review, in entry order.
 */
const reviewsOf = (list) =>
  list.entries.flatMap((entry) =>
    Object.keys(milestonesOf(entry)).map((milestone) => ({
      key: keyOf(entry, milestone),
      title: titleOf(entry, milestone),
    }))
  );
/**
 * Whether an issue belongs to a review: by its marker's key, or, when it carries no marker, by
 * its exact title. A marker decides alone, so a title another review takes never moves an issue.
 * @type {(issue: Issue, key: string, title: string) => boolean}
 */
const belongsTo = (issue, key, title) => {
  const marked = markedKey(issue);
  return marked === undefined ? issue.title === title : marked === key;
};
/** Orders a review's issues so the one it acts on is first: an open one, else the one closed last. */
/** @type {(a: Issue, b: Issue) => number} */
const actedOnFirst = (a, b) =>
  Number(b.state === "open") - Number(a.state === "open") ||
  (b.closed_at ?? "").localeCompare(a.closed_at ?? "") ||
  b.number - a.number;

/**
 * The problems of a well-formed review's date: after `today`, before its milestone without an early
 * reason or more than `EARLY_DAYS` before it with one, or an early field on a review not early.
 * @type {(review: string, date: string, milestone: string, early: unknown, today: string) => string[]}
 */
function dateProblems(review, date, milestone, early, today) {
  const problems = [];
  if (date > today) problems.push(`${review} dated ${date}, after today ${today}`);
  const why = fieldsOf(early).reason;
  if (early !== undefined && !(typeof why === "string" && why.trim().length > 0)) {
    problems.push(`${review} has an early field without a non-empty reason`);
  }
  const daysEarly = daysBetween(date, milestone);
  if (date >= milestone) {
    if (early !== undefined) {
      problems.push(`${review} dated ${date} has an early field, but is not before ${milestone}`);
    }
  } else if (early === undefined) {
    problems.push(`${review} dated ${date}, before ${milestone}`);
  } else if (daysEarly > EARLY_DAYS) {
    const bound = `an early review may be at most ${daysText(EARLY_DAYS)} early`;
    problems.push(
      `${review} dated ${date} is ${daysText(daysEarly)} before ${milestone}; ${bound}`
    );
  }
  return problems;
}

/**
 * @method validate
 * @description Every reason the list cannot be trusted, in entry order. Among them: a review
 *   dated after `today`, since its date is the day it was written, a review dated before its
 *   milestone unless it carries `early: { reason }` and is at most `EARLY_DAYS` early, and an id
 *   that holds `-->`, `--!>` or a line break, which would end its issue's marker before the key
 *   does.
 * @param {unknown} list - The parsed list.
 * @param {string} [today] - The day the list is read, `YYYY-MM-DD`; the current UTC day by default.
 * @returns {string[]} One message per problem; empty when the list can be trusted.
 */
export function validate(list, today = utcToday()) {
  if (!day(today)) return [`today ${today} is not a YYYY-MM-DD date`];
  const { entries } = fieldsOf(list);
  if (!Array.isArray(entries)) return ["the list has no `entries` array"];
  const problems = [];
  const seen = new Set();
  for (const [index, raw] of entries.entries()) {
    const fields = fieldsOf(raw);
    const shape = SHAPES[String(fields.kind)] ?? { kind: () => false };
    const malformed = Object.keys(shape).filter((field) => !shape[field]?.(fields[field]));
    if (malformed.length > 0) {
      problems.push(`entry ${index}: missing or malformed ${malformed.join(", ")}`);
      continue;
    }
    const entry = /** @type {Entry} */ (/** @type {unknown} */ (fields));
    const id = idOf(entry);
    if (seen.has(id)) problems.push(`entry ${index}: duplicate id ${id}`);
    seen.add(id);
    if (MARKER_BREAK.test(id)) {
      problems.push(
        `entry ${index}: id ${JSON.stringify(id)} contains \`-->\`, \`--!>\` or a line break, ` +
          "which ends the marker of its issue early"
      );
    }
    const dates = milestonesOf(entry);
    for (const [key, days] of entry.kind === "package" ? Object.entries(MILESTONE_DAYS) : []) {
      const derived = addDays(entry.published, days);
      if (dates[key] !== derived) {
        problems.push(`${id}: ${key} is ${dates[key]}, derived ${derived}`);
      }
    }
    for (const [key, done] of Object.entries(entry.reviews)) {
      const { date, outcome, note, early } = fieldsOf(done);
      const wellFormed =
        day(date) && OUTCOMES.includes(String(outcome)) && typeof note === "string";
      if (!(key in dates)) {
        problems.push(`${id}: review of unknown milestone ${key}`);
      } else if (!wellFormed) {
        problems.push(`${id}: review ${key} needs a date, a clean or flagged outcome, and a note`);
      } else {
        problems.push(
          ...dateProblems(`${id}: review ${key}`, date, String(dates[key]), early, today)
        );
      }
    }
  }
  return problems;
}

/**
 * The reviews due on or before `today` and not recorded yet, each with the days it is overdue (0 on
 * its milestone day). An unrecorded review stays due every day after its milestone, so a day that
 * passes unreviewed is carried over until the review is recorded.
 * @type {(list: List, today: string) => Due[]}
 */
export const dueToday = (list, today) =>
  list.entries.flatMap((entry) =>
    Object.entries(milestonesOf(entry)).flatMap(([milestone, date]) =>
      text(date) && date <= today && !(milestone in entry.reviews)
        ? [{ entry, milestone, date, overdueDays: daysBetween(date, today) }]
        : []
    )
  );

/**
 * @description The closing of every open issue that belongs to no review of the list, due or not,
 *   with a comment that states only what holds when it closes: no review bears its title and no
 *   marker names one, or no entry has the review its marker names.
 * @param {ReviewTie[]} reviews - Every review of the list.
 * @param {string} today - The day of the firing, `YYYY-MM-DD`.
 * @param {Issue[]} issues - The issues the reminder opened.
 * @returns {Action[]} One closing per orphan, with the comment that says why.
 */
function closingsOf(reviews, today, issues) {
  return issues
    .filter(
      (issue) =>
        issue.state === "open" && !reviews.some(({ key, title }) => belongsTo(issue, key, title))
    )
    .map((issue) => {
      const key = markedKey(issue);
      const why =
        key === undefined
          ? "no review of `scripts/testing/maturity-watchlist.json` bears this title, and this " +
            "issue carries no marker that names one"
          : `no entry of \`scripts/testing/maturity-watchlist.json\` has the review \`${key}\` ` +
            "that this issue's marker names";
      const body = `Closed on ${today}: ${why}.`;
      return {
        action: "close",
        title: issue.title,
        number: issue.number,
        body,
        patch: { state: "closed" },
      };
    });
}

/**
 * @description The marking of every open issue that carries no marker and bears the title of a
 *   review of the list, due or not: its body gets that review's marker, so a later title of the
 *   entry keeps it that review's issue instead of an orphan. Two reviews with one title give it
 *   the first one's.
 * @param {ReviewTie[]} reviews - Every review of the list.
 * @param {Issue[]} issues - The issues the reminder opened.
 * @returns {Action[]} One `mark` per such issue, which sets its body to the marked one.
 */
const markingsOf = (reviews, issues) =>
  issues.flatMap((issue) => {
    const review = reviews.find(({ title }) => title === issue.title);
    if (issue.state !== "open" || markedKey(issue) !== undefined || !review) return [];
    const patch = { body: bodyMarked(issue, review.key) };
    return [{ action: "mark", title: issue.title, number: issue.number, patch }];
  });

/**
 * @description One line per issue of the label the reminder did not open, which it never acts on.
 * @param {Issue[]} issues - The issues of the label another author opened.
 * @returns {Action[]} One `leave` per issue, which calls nothing, with the reason it prints.
 */
const leavesOf = (issues) =>
  issues.map(({ title, number, user }) => {
    const author = user?.login ?? "an unnamed author";
    const why = `opened by ${author}, not by the reminder, so it is left alone`;
    return { action: "leave", title, number, why };
  });

/**
 * @method planReminders
 * @description The actions of one firing, on the issues the reminder opened and no other. First a
 *   `leave` line for each issue of the label another author opened; then the marking of each open
 *   issue with no marker that bears a review's title; then one action per due review: open its
 *   issue, comment while it is open, skip it when it was closed today, and reopen it when it was
 *   closed on an earlier day while the review is still unrecorded; last, the closing of every open
 *   issue that belongs to no review of the list. A review acts on its open issue, else on the one
 *   closed last; an issue that bears an earlier title of its entry takes the current one, and a
 *   reopened issue with no marker gets the review's. An action's `body` is the comment it posts, or
 *   the body of the issue it opens, which carries the review's marker; its `patch` is the fields
 *   it sets on the issue, and `why` is the reason printed beside a `leave` line.
 * @param {List} list - A list `validate` accepts.
 * @param {string} today - The day of the firing, `YYYY-MM-DD`.
 * @param {Issue[]} issues - Every issue of the label, open and closed, with its author.
 * @returns {Action[]} The actions in the order the firing runs them.
 */
export function planReminders(list, today, issues) {
  const own = issues.filter(openedByReminder);
  const reviews = reviewsOf(list);
  const reminders = dueToday(list, today).map(({ entry, milestone, date, overdueDays }) => {
    const id = idOf(entry);
    const key = keyOf(entry, milestone);
    const title = titleOf(entry, milestone);
    const issue = own.filter((candidate) => belongsTo(candidate, key, title)).sort(actedOnFirst)[0];
    const retitled = issue !== undefined && issue.title !== title;
    const close =
      `Record the outcome under \`reviews.${milestone}\` in \`scripts/testing/maturity-watchlist.json\`, ` +
      "then close this issue: closing it cancels the day's later reminders, and the issue reopens " +
      "the next day while the review stays unrecorded.";
    if (issue?.state === "open") {
      const late = overdueDays > 0 ? `; due ${date}, ${daysText(overdueDays)} overdue` : "";
      return {
        action: "comment",
        title,
        number: issue.number,
        body: `Still open on ${today}${late}.`,
        ...(retitled && { patch: { title } }),
      };
    }
    if (issue && issue.closed_at?.slice(0, 10) === today) {
      return { action: "skip", title, number: issue.number };
    }
    if (issue) {
      const body =
        `Reopened on ${today}: the review is still not recorded ${daysText(overdueDays)} after ` +
        `its milestone, ${date}.\n\n${close}`;
      /** @type {Record<string, string>} */
      const patch = { state: "open" };
      if (retitled) patch.title = title;
      if (markedKey(issue) === undefined) patch.body = bodyMarked(issue, key);
      return { action: "reopen", title, number: issue.number, body, patch };
    }
    const facts =
      entry.kind === "date"
        ? `Due ${entry.due}. See ${entry.refs.join("; ")}.`
        : `${[id, ...(entry.members ?? [])].join(", ")}: published ${entry.published}, entered on ` +
          `${entry.entered.date} (${entry.entered.commit}, #${entry.entered.pr}) inside the 7-day ` +
          "maturity buffer. Check the advisories (OSV, GitHub), the upstream issues opened since " +
          "and the release notes, and confirm it works here.";
    const late =
      overdueDays > 0
        ? `\n\nThis review was due ${date} and is ${daysText(overdueDays)} overdue.`
        : "";
    return { action: "open", title, body: `${facts}${late}\n\n${close}\n\n${markerOf(key)}` };
  });
  return [
    ...leavesOf(issues.filter((issue) => !openedByReminder(issue))),
    ...markingsOf(reviews, own),
    ...reminders,
    ...closingsOf(reviews, today, own),
  ];
}

/**
 * @description Every issue of the label, open and closed, with its author, read page by page with
 *   no `since`: an issue is found whatever its last update, so a review whose milestone moved past
 *   it still finds its issue. A page that fails throws before any action, so no partial listing
 *   acts.
 * @param {Call} call - The run's one way to the GitHub API.
 * @returns {Promise<Issue[]>} The issues, pull requests left out.
 */
async function listIssues(call) {
  /** @type {Issue[]} */
  const issues = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const query = `labels=${LABEL}&state=all&per_page=${PER_PAGE}&page=${page}`;
    const listed = await (await call("GET", `/issues?${query}`)).json();
    if (!Array.isArray(listed)) throw new Error("GET /issues: no list");
    const kept = listed.filter((issue) => record(issue) && !issue.pull_request);
    for (const { number, title, state, closed_at, body, user } of kept) {
      const { login, type } = fieldsOf(user);
      issues.push({
        ...{ number, title, state },
        closed_at: typeof closed_at === "string" ? closed_at : null,
        body: typeof body === "string" ? body : null,
        user: text(login) && text(type) ? { login, type } : null,
      });
    }
    if (listed.length < PER_PAGE) return issues;
  }
  throw new Error(`GET /issues: more than ${MAX_PAGES} pages of ${PER_PAGE} issues`);
}

/**
 * @description Lists every issue of the label, creates the label before the first issue needs it,
 *   and runs each planned action, logging it as it completes, with the reason of a `leave` line,
 *   which calls nothing. Every action that changes an issue sends that change before its comment,
 *   so a comment never states a closing, a reopening or a title the issue does not have: a
 *   closing whose request fails posts no comment and is planned again at the next firing.
 * @param {List} list - A list `validate` accepts.
 * @param {string} today - The day of the firing, `YYYY-MM-DD`.
 * @param {NodeJS.ProcessEnv} env - Holds `GITHUB_TOKEN` and `GITHUB_REPOSITORY`.
 * @param {typeof fetch} fetchImpl - The fetch every request goes through.
 * @param {string[]} log - Receives one line per action completed.
 * @returns {Promise<void>} Settles once every action ran; rejects on the first failed request.
 */
async function remind(list, today, env, fetchImpl, log) {
  /** @type {Call} */
  const call = async (method, path, body, absentOk = false) => {
    const authorization = `Bearer ${env.GITHUB_TOKEN}`;
    const headers = { accept: "application/vnd.github+json", authorization };
    const url = `https://api.github.com/repos/${env.GITHUB_REPOSITORY}${path}`;
    const response = await fetchImpl(url, { method, headers, body: JSON.stringify(body) });
    if (response.ok || (absentOk && response.status === 404)) return response;
    const route = `${method} ${path.split("?")[0]}`;
    throw new Error(`${route} answered ${response.status}: ${await response.text()}`);
  };
  const actions = planReminders(list, today, await listIssues(call));
  if (actions.some(({ action }) => action === "open")) {
    const label = await call("GET", `/labels/${LABEL}`, undefined, true);
    if (label.status === 404) await call("POST", "/labels", { name: LABEL, color: "fbca04" });
  }
  for (const { action, title, number, body, patch, why } of actions) {
    const comment = () => call("POST", `/issues/${number}/comments`, { body });
    if (action === "open") await call("POST", "/issues", { title, body, labels: [LABEL] });
    if (patch) await call("PATCH", `/issues/${number}`, patch);
    if (action === "comment" || action === "reopen" || action === "close") await comment();
    log.push(`${action}${number ? ` #${number}` : ""}: ${title}${why ? ` (${why})` : ""}`);
  }
}

/**
 * Reads the list and validates it as of `today`, or answers why it cannot.
 * @type {(file: string, today: string) => { list: List } | { outcome: Outcome }}
 */
function load(file, today) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { outcome: refuse(`${file} is unreadable: ${reason(error)}`) };
  }
  const problems = validate(parsed, today);
  if (problems.length > 0) return { outcome: { exitCode: 1, messages: problems } };
  return { list: /** @type {List} */ (parsed) };
}

/**
 * Parses the flags of one mode, refusing an unknown flag or a `--today` that is not a date.
 * @type {(argv: string[], options: import("node:util").ParseArgsOptionsConfig) => { values: Record<string, unknown>, today: string } | { outcome: Outcome }}
 */
function parse(argv, options) {
  let values;
  try {
    values = parseArgs({ args: argv, options }).values;
  } catch (error) {
    return { outcome: refuse(`${reason(error)}; ${USAGE}`) };
  }
  const today = String(values.today ?? utcToday());
  if (!day(today)) return { outcome: refuse(`--today ${today} is not a YYYY-MM-DD date`) };
  return { values, today };
}

/**
 * Runs the check: the list must be valid on the day it runs (`--today`, or the UTC date), and no
 * review may stay unrecorded more than `GRACE_DAYS` past its milestone. The list file is
 * injectable, so the suite drives every path without the repository's list.
 * @type {(argv: string[], io?: { file?: string }) => Outcome}
 */
export function runCli(argv, { file = LIST_FILE } = {}) {
  const parsed = parse(argv, CHECK_OPTIONS);
  if ("outcome" in parsed) return parsed.outcome;
  if (!parsed.values.check) return refuse(USAGE);
  const loaded = load(file, parsed.today);
  if ("outcome" in loaded) return loaded.outcome;
  const overdue = dueToday(loaded.list, parsed.today)
    .filter(({ overdueDays }) => overdueDays > GRACE_DAYS)
    .map(
      ({ entry, milestone, date, overdueDays }) =>
        `${idOf(entry)}: review ${milestone} was due ${date}, ${overdueDays} days ago, ` +
        "and is not recorded"
    );
  if (overdue.length > 0) return { exitCode: 1, messages: overdue };
  return { exitCode: 0, messages: [`${loaded.list.entries.length} entries, all valid`] };
}

/**
 * Runs the reminder on a list valid on the day it runs (`--today`, or the UTC date), refusing any
 * other before a call. It lists the issues on every run, a day with no review due among them, so
 * an issue whose entry left the list is closed without waiting for another review. The list
 * file, the environment and fetch are injectable, so the suite drives every path without the
 * repository's list or the GitHub API.
 * @type {(argv: string[], io?: { env?: NodeJS.ProcessEnv, file?: string, fetchImpl?: typeof fetch }) => Promise<Outcome>}
 */
export async function runRemind(argv, io = {}) {
  const { env = process.env, file = LIST_FILE, fetchImpl = globalThis.fetch } = io;
  const parsed = parse(argv, REMIND_OPTIONS);
  if ("outcome" in parsed) return parsed.outcome;
  const { values, today } = parsed;
  if (!values.remind) return refuse(USAGE);
  const loaded = load(file, today);
  if ("outcome" in loaded) return loaded.outcome;
  const { list } = loaded;
  const plan = planReminders(list, today, []).map(({ action, title }) => `${action}: ${title}`);
  if (values["dry-run"]) return { exitCode: 0, messages: plan };
  const missing = ["GITHUB_TOKEN", "GITHUB_REPOSITORY"].filter((name) => !text(env[name]));
  if (missing.length > 0) {
    return refuse(`--remind needs ${missing.join(" and ")} in the environment`);
  }
  /** @type {string[]} */
  const log = [];
  try {
    await remind(list, today, env, fetchImpl, log);
    return { exitCode: 0, messages: log };
  } catch (error) {
    return { exitCode: 1, messages: [...log, `GitHub API: ${reason(error)}`] };
  }
}

/** True only when this file is the process entry point, so importing its exports runs nothing. */
const entryPoint = process.argv[1];
if (entryPoint !== undefined && existsSync(entryPoint)) {
  if (realpathSync(entryPoint) === fileURLToPath(import.meta.url)) {
    const argv = process.argv.slice(2);
    const outcome = argv.includes("--remind") ? await runRemind(argv) : runCli(argv);
    const stream = outcome.exitCode === 0 ? process.stdout : process.stderr;
    for (const message of outcome.messages) stream.write(`maturity-watchlist: ${message}\n`);
    process.exitCode = outcome.exitCode;
  }
}
