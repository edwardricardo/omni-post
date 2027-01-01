// @ts-check
/**
 * @file verified-secrets-gate.mjs
 * @description Scans the whole history of the checkout with TruffleHog and is red when a credential
 *   in it still works at its provider, or when the scan did not cover the history. With `--since`
 *   it judges the commits of a pull request alone.
 *
 *   WHAT IT NEVER PRINTS. The repository is public, so its job logs, artifacts and issues are too:
 *   no line names a file, a commit, a detector or a value, and TruffleHog's own output is neither
 *   printed nor kept. A red run prints how many findings there are and the command that shows them
 *   in a full clone.
 *
 *   THE VERDICT. TruffleHog exits 183 on a finding only under `--fail`, and 0 on a source it could
 *   not read unless `--fail-on-scan-errors` is given; the gate passes both and reads the report
 *   itself. A finding TruffleHog verified is a working credential. One it reports as unverified with
 *   no error is not: its provider refused it, or its kind has no provider to ask. One it could not
 *   check, because the provider did not answer, leaves the scan incomplete, as does any other answer (another exit, a signal, a binary that does not start, a line that is not a
 *   finding, an exit and a report that disagree). A shallow checkout is refused before the scan: it
 *   would pass on the few commits it holds.
 *
 *   `--since <commit>` reads the same history and judges the findings of the commits HEAD has and
 *   that commit does not: a finding of the base belongs to the scan of the whole history, and no
 *   pull request could repair it. No commit to judge is an incomplete scan.
 *
 *   WHAT TRUFFLEHOG PASSES OVER. It reads the lines each commit adds to its parent and nothing of a
 *   merge, so what a merge wrote itself, as where a conflict was resolved by hand, is handed to it
 *   apart: the lines no parent holds, or the whole file when git takes it for binary and prints no
 *   line of it. It obeys a comment that asks it to pass over a line; no scan of this repository obeys one,
 *   so a commit that carries it leaves the scan incomplete.
 *
 *   TWO EXCEPTIONS, both for a finding nobody could check; neither covers a credential that works.
 *   - A URL whose host no public name server can hold (a single label such as `db`, or a name under
 *     a reserved domain such as `db.example.com`) is counted and set aside: documents and suites
 *     are full of them and no run could ever check one. So the real password of a database behind a
 *     private name is not seen here; gitleaks reads each commit for it.
 *   - A finding at a place of `KNOWN_UNCHECKED`, each one a commit, a file and a line. A commit
 *     never changes, so neither does what a place covers. Every scan has to come across every place,
 *     whatever it says of it: one that does not read less than the history, or the place is there
 *     for nothing, and it is red either way.
 *
 *   `--remind` keeps one issue, label `secret-scan-red`, through `lib/issue-reminder.mjs`: opened by
 *   the first red run, commented on once a day while the scan stays red, and closed by the first
 *   run that covers the history and finds nothing. TruffleHog reads content this repository does
 *   not control, so the token `gh` uses is not in its environment.
 *
 *   EXIT CODES: 0 what it judges was read and holds no working credential; 1 it holds at least one;
 *   2 a usage error, which scans nothing; 3 the scan is incomplete, or it is clean and the issue
 *   could not be kept.
 *
 *   Usage: `node scripts/testing/verified-secrets-gate.mjs [--remind | --since <commit>]`
 * @layer infrastructure
 */
import { spawnSync } from "node:child_process";
import { createGh, fieldsOf, remindIssues } from "./lib/issue-reminder.mjs";
import { utcDay } from "./lib/instants.mjs";
import { isEntryPoint } from "./lib/script-entry.mjs";
import { codeOf, ghFailure } from "./lib/terminal-text.mjs";

/** @typedef {import("./lib/issue-reminder.mjs").Gh} Gh */
/**
 * @typedef {object} Answer What a finished command left behind.
 * @property {number | null} status Its exit code, or null when a signal ended it or it never started.
 * @property {string} stdout
 * @property {string} end How it ended, for a log line: its exit code, the signal that ended it, or
 *   the code of the error that stopped it. It holds nothing the command printed.
 */
/** @typedef {{ readonly limit?: number, readonly input?: string }} RunOptions */
/** @typedef {(command: string, args: readonly string[], env: NodeJS.ProcessEnv, options?: RunOptions) => Answer} Run */
/** @typedef {{ verdict: "CLEAN" | "FOUND" | "INCOMPLETE", findings: number, unchecked: number, setAside: number, known: number, unseen: number }} Judgement */
/** @typedef {{ readonly commit: string, readonly file: string, readonly line: number }} Place */

export const EXIT = Object.freeze({ CLEAN: 0, FOUND: 1, USAGE: 2, INCOMPLETE: 3 });

/** The exit code TruffleHog keeps for "results were found", given `--fail`. */
const FOUND_STATUS = 183;

/** What every scan asks for. `--no-update` keeps the pinned, checksummed binary from replacing itself. */
const SCAN_OPTIONS = Object.freeze([
  "--results=verified,unknown,unverified",
  "--json",
  "--fail",
  "--fail-on-scan-errors",
  "--no-update",
]);

/** The scan of the history. */
export const SCAN = Object.freeze(["git", "file://.", ...SCAN_OPTIONS]);

/** The scan of a text handed on the standard input. */
export const SCAN_INPUT = Object.freeze(["stdin", ...SCAN_OPTIONS]);

/** The comment TruffleHog obeys, put together so that this file does not carry it. */
const PASS_OVER = ["trufflehog", "ignore"].join(":");

/** What a reader runs in a full clone to see the findings; TruffleHog cannot read a worktree. */
const REPRODUCE = "trufflehog git file://. --results=verified,unknown --no-update";

/**
 * The places of the history whose finding is an invented credential, so there is nothing to revoke:
 * the user `u` with the password `p`, at two host names a suite of this gate made up.
 * An entry is added by the Maintainer's decision alone.
 * @type {readonly Place[]}
 */
export const KNOWN_UNCHECKED = Object.freeze(
  [166, 167].map((line) =>
    Object.freeze({
      commit: "7cec60afb69bb3e5d27c843bc1e3caccac7165f4",
      file: "apps/api/tests/unit/scripts/verifiedSecretsGate.test.ts",
      line,
    })
  )
);

/** A whole commit id. */
const COMMIT = /^[0-9a-f]{40}$/;

export const LABEL = Object.freeze({
  name: "secret-scan-red",
  color: "b60205",
  description: "The nightly scan for working credentials is red",
});
export const TITLE = "Nightly secret scan is red";

/** The variables that carry a GitHub token to `gh`. */
const TOKEN_VARIABLES = new Set(["GH_TOKEN", "GITHUB_TOKEN"]);

/**
 * The domains no public name server holds: the reserved names of RFC 2606 and RFC 6761, and
 * `internal`, which ICANN set apart for private networks. A host is matched whole, letter by letter,
 * so a list of hosts (`a.net,db.internal`) or an encoded one is not private.
 */
const PRIVATE_HOST =
  /^(?:[a-z][a-z0-9-]*|[a-z0-9.-]+\.(?:test|example|invalid|localhost|internal|local)|(?:[a-z0-9.-]+\.)?example\.(?:com|net|org))$/i;

/**
 * @description Whether a credential is a URL whose host has no public address by its very name.
 * @param {unknown} raw The credential as TruffleHog reports it.
 * @returns {boolean} False for anything that is not a URL with one host, a second host in the query
 *   (`?host=`, which PostgreSQL clients read) included.
 */
export function pointsNowherePublic(raw) {
  if (typeof raw !== "string" || !URL.canParse(raw)) return false;
  const { hostname, search } = new URL(raw);
  return PRIVATE_HOST.test(hostname) && !/host/i.test(search);
}

/**
 * @description The place of the history a finding names.
 * @param {Record<string, unknown>} finding
 * @returns {{ commit: unknown, file: unknown, line: unknown }} Undefined where it names none.
 */
function placeOf(finding) {
  const { commit, file, line } = fieldsOf(fieldsOf(fieldsOf(finding.SourceMetadata).Data).Git);
  return { commit, file, line };
}

/**
 * @description Reads a finished scan.
 * @param {Answer} answer
 * @param {object} scope
 * @param {readonly Place[]} scope.places The places whose finding is known.
 * @param {ReadonlySet<unknown> | null} scope.commits The commits to judge; null judges them all. A
 *   finding that names no commit is always judged.
 * @returns {Judgement} `unchecked` counts the findings nobody could check, `setAside` those whose
 *   host has no public address, `known` those at a known place, and `unseen` the known places the
 *   scan did not come across.
 */
export function judgeScan({ status, stdout }, { places, commits }) {
  const lines = stdout.split("\n").filter((line) => line.trim() !== "");
  const counts = { findings: 0, unchecked: 0, setAside: 0, known: 0 };
  /** @type {Set<Place>} */
  const seen = new Set();
  let readable = true;
  for (const line of lines) {
    /** @type {Record<string, unknown>} */
    let finding = {};
    try {
      finding = fieldsOf(JSON.parse(line));
    } catch {
      readable = false;
    }
    if (typeof finding.DetectorName !== "string") {
      readable = false;
      continue;
    }
    const at = placeOf(finding);
    const place = places.find(
      ({ commit, file, line: row }) => commit === at.commit && file === at.file && row === at.line
    );
    if (place !== undefined) seen.add(place);
    if (commits !== null && at.commit !== undefined && !commits.has(at.commit)) continue;
    if (finding.Verified === true) counts.findings += 1;
    else if (finding.VerificationError === undefined) continue;
    else if (place !== undefined) counts.known += 1;
    else if (pointsNowherePublic(finding.Raw)) counts.setAside += 1;
    else counts.unchecked += 1;
  }
  const unseen = places.length - seen.size;
  if (counts.findings > 0) return { verdict: "FOUND", ...counts, unseen };
  const finished = status === (lines.length > 0 ? FOUND_STATUS : 0);
  const clean = finished && readable && counts.unchecked === 0 && unseen === 0;
  return { verdict: clean ? "CLEAN" : "INCOMPLETE", ...counts, unseen };
}

/**
 * @description Keeps the scan's one issue: open while it is red, closed once it is clean. Its text
 *   is the same for both reds and holds nothing the scan read.
 * @param {object} input
 * @param {Gh} input.gh
 * @param {boolean} input.red
 * @param {string} input.today `YYYY-MM-DD`, in UTC.
 * @returns {string[]} One line per action.
 */
function keepIssue({ gh, red, today }) {
  /** @type {string[]} */
  const log = [];
  if (red) {
    const reproduce = `Run \`${REPRODUCE}\` in a full clone of the repository to see why. The details stay out of this issue and of the job's log, since both are public.`;
    remindIssues({
      gh,
      label: LABEL,
      reminders: [
        {
          title: TITLE,
          body: `The nightly scan of the repository's history is red on ${today}. ${reproduce}\n\nA credential that still works is revoked at its provider first. The first clean scan closes this issue.`,
          comment: `Still red on ${today}.`,
        },
      ],
      today,
      log,
    });
    return log;
  }
  /** @type {unknown} */
  const open = JSON.parse(
    gh(["issue", "list", "--label", LABEL.name, "--state", "open", "--json", "number,title"])
  );
  if (!Array.isArray(open)) throw new Error("the listing of the open issues is not a list");
  for (const issue of open.map((entry) => fieldsOf(entry))) {
    if (issue.title !== TITLE) continue;
    gh(["issue", "close", String(issue.number), "--comment", `Clean on ${today}.`]);
    log.push(`close #${String(issue.number)}: ${TITLE}`);
  }
  return log;
}

/** The letters git escapes in a name it quotes, each with the byte it stands for. */
const ESCAPED = Object.freeze({ a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 });

/**
 * @description A file's name as a diff writes it: git quotes one that holds a quote, a backslash, a
 *   control character or a letter outside ASCII, and escapes its bytes.
 * @param {string} written
 * @returns {string}
 */
function nameOf(written) {
  if (!written.startsWith('"')) return written;
  const bytes = written.slice(1, -1).replace(/\\([0-7]{3}|.)/g, (_all, escape) => {
    if (escape.length === 3) return String.fromCharCode(Number.parseInt(escape, 8));
    return Object.hasOwn(ESCAPED, escape)
      ? String.fromCharCode(ESCAPED[/** @type {keyof typeof ESCAPED} */ (escape)])
      : escape;
  });
  return Buffer.from(bytes, "latin1").toString("utf8");
}

/**
 * @description What merges wrote themselves, which is in none of their parents.
 * @param {string} printed What `git log --cc` printed with `%x00%H` as its format: a line no parent
 *   holds starts with one `+` per parent.
 * @returns {{ lines: string[], unprinted: string[] }} `lines`, each without its two first marks (a
 *   file's name line comes along: it holds nothing a scan could miss), and `unprinted`, the files git
 *   takes for binary, as `<commit>:<name>`. One the merge deleted holds nothing.
 */
function writtenByMerges(printed) {
  /** @type {{ lines: string[], unprinted: string[] }} */
  const written = { lines: [], unprinted: [] };
  let commit = "";
  let name = "";
  let deleted = false;
  for (const line of printed.split("\n")) {
    if (line.startsWith("++")) written.lines.push(line.slice(2));
    else if (line.startsWith("\0")) commit = line.slice(1);
    else if (line.startsWith("diff --cc ")) {
      name = nameOf(line.slice("diff --cc ".length));
      deleted = false;
    } else if (line.startsWith("deleted file mode ")) deleted = true;
    else if (line === "Binary files differ" && !deleted)
      written.unprinted.push(`${commit}:${name}`);
  }
  return written;
}

/**
 * @description Scans the history, unless the checkout does not hold it or what to judge is unknown.
 * @param {object} input
 * @param {Run} input.run
 * @param {NodeJS.ProcessEnv} input.env The environment of the commands.
 * @param {string | null} input.since The base of a pull request; null judges the whole history.
 * @param {readonly Place[]} input.places The places whose finding is known.
 * @returns {{ judgement: Judgement, subject: string, cause: string }} `subject` names what is
 *   judged and `cause` why the scan is incomplete, when it is.
 */
function scanHistory({ run, env, since, places }) {
  /** @type {(subject: string, cause: string) => { judgement: Judgement, subject: string, cause: string }} */
  const unread = (subject, cause) => ({
    judgement: {
      verdict: "INCOMPLETE",
      findings: 0,
      unchecked: 0,
      setAside: 0,
      known: 0,
      unseen: 0,
    },
    subject,
    cause,
  });
  const depth = run("git", ["rev-parse", "--is-shallow-repository"], env);
  if (depth.status !== 0 || depth.stdout.trim() !== "false") {
    return unread("the history", "The checkout does not hold the whole history");
  }
  const range = since === null ? "HEAD" : `${since}..HEAD`;
  /** @type {Set<string> | null} */
  let commits = null;
  if (since !== null) {
    const listed = run("git", ["rev-list", range], env);
    commits = new Set(listed.stdout.split("\n").filter((line) => line !== ""));
    if (listed.status !== 0 || commits.size === 0) {
      return unread("the pull request", `The commits to judge are unknown (${listed.end})`);
    }
  }
  const subject =
    commits === null
      ? "the whole history"
      : `each of the ${String(commits.size)} commit(s) since the base`;

  const asking = run(
    "git",
    ["log", "--text", "--regexp-ignore-case", `-G${PASS_OVER}`, "--format=%H", range],
    env
  );
  const merged = run(
    "git",
    ["log", "--merges", "--cc", "--no-color", "--format=%x00%H", range],
    env
  );
  for (const { status, end } of [asking, merged]) {
    if (status !== 0) return unread(subject, `git did not print the commits (${end})`);
  }
  const { lines: written, unprinted } = writtenByMerges(merged.stdout);
  for (const file of unprinted) {
    const { status, stdout, end } = run("git", ["cat-file", "blob", file], env);
    if (status !== 0) return unread(subject, `git did not hand over a file of a merge (${end})`);
    // A text of two bytes a letter reads as a plain one without its zero bytes.
    written.push(...stdout.replaceAll("\0", "").split("\n"));
  }
  const passedOver =
    asking.stdout.split("\n").filter((line) => line !== "").length +
    written.filter((line) => line.toLowerCase().includes(PASS_OVER)).length;

  const scans = [{ scan: run("trufflehog", SCAN, env), scope: { places, commits } }];
  if (written.length > 0) {
    scans.push({
      scan: run("trufflehog", SCAN_INPUT, env, { input: written.join("\n") }),
      scope: { places: [], commits: null },
    });
  }
  const judged = scans.map(({ scan, scope }) => ({ scan, ...judgeScan(scan, scope) }));
  /** @type {(count: "findings" | "unchecked" | "setAside" | "known" | "unseen") => number} */
  const total = (count) => judged.reduce((sum, each) => sum + each[count], 0);
  const [findings, unchecked, unseen] = [total("findings"), total("unchecked"), total("unseen")];
  const clean = passedOver === 0 && judged.every(({ verdict }) => verdict === "CLEAN");
  const unfinished = judged.find(
    ({ scan, verdict }) =>
      verdict === "INCOMPLETE" && scan.status !== 0 && scan.status !== FOUND_STATUS
  );
  const end = (unfinished ?? judged[0])?.scan.end;
  return {
    judgement: {
      verdict: findings > 0 ? "FOUND" : clean ? "CLEAN" : "INCOMPLETE",
      findings,
      unchecked,
      setAside: total("setAside"),
      known: total("known"),
      unseen,
    },
    subject,
    cause:
      unchecked > 0
        ? `${String(unchecked)} finding(s) could not be checked with their provider`
        : unfinished === undefined && passedOver > 0
          ? `${String(passedOver)} commit(s) ask the scanner to pass over a line`
          : unfinished === undefined && unseen > 0
            ? `${String(unseen)} known finding(s) did not appear`
            : `TruffleHog did not finish reading the history (${String(end)})`,
  };
}

/**
 * @description What the arguments ask for.
 * @param {readonly string[]} argv
 * @returns {{ remind: boolean, since: string | null } | null} Null for anything that is not one of
 *   the forms of the usage line.
 */
function readArguments(argv) {
  const [option, since] = argv;
  if (option === undefined) return { remind: false, since: null };
  if (option === "--remind" && argv.length === 1) return { remind: true, since: null };
  if (option === "--since" && argv.length === 2 && since !== undefined && COMMIT.test(since)) {
    return { remind: false, since };
  }
  return null;
}

/**
 * @description One run of the gate.
 * @param {object} input
 * @param {readonly string[]} input.argv The arguments after the script's name.
 * @param {Run} input.run Runs `git` and `trufflehog`.
 * @param {Gh} input.gh Runs GitHub's CLI.
 * @param {NodeJS.ProcessEnv} input.env The environment the scan starts from.
 * @param {number} input.now The instant of the run, in milliseconds.
 * @param {readonly Place[]} [input.known] The places whose finding is known.
 * @returns {{ exitCode: number, lines: string[] }}
 */
export function runGate({ argv, run, gh, env, now, known: places = KNOWN_UNCHECKED }) {
  const asked = readArguments(argv);
  if (asked === null) {
    return {
      exitCode: EXIT.USAGE,
      lines: [
        "Usage: node scripts/testing/verified-secrets-gate.mjs [--remind | --since <commit>]",
      ],
    };
  }
  const scanEnv = Object.fromEntries(
    Object.entries(env).filter(([name]) => !TOKEN_VARIABLES.has(name))
  );
  const { judgement, subject, cause } = scanHistory({
    run,
    env: scanEnv,
    since: asked.since,
    places,
  });
  const { verdict, findings, setAside, known } = judgement;
  const lines = [
    {
      CLEAN: `verified-secrets: ${subject} was read and holds no working credential (set aside: ${String(setAside)} URL(s) to a host with no public address, ${String(known)} known finding(s)).`,
      FOUND: `::error title=A credential in the history still works::${String(findings)} finding(s). Revoke each one at its provider first. To see them, run in a full clone: ${REPRODUCE}`,
      INCOMPLETE: `::error title=The secret scan is incomplete::${cause}, so ${subject} is not known to be clean. To see why, run in a full clone: ${REPRODUCE}`,
    }[verdict],
  ];
  let exitCode = EXIT[verdict];
  if (asked.remind) {
    try {
      lines.push(...keepIssue({ gh, red: verdict !== "CLEAN", today: utcDay(now) }));
    } catch (error) {
      lines.push(`::error title=The secret scan's issue was not kept::${ghFailure(error)}`);
      if (exitCode === EXIT.CLEAN) exitCode = EXIT.INCOMPLETE;
    }
  }
  return { exitCode, lines };
}

/**
 * How long a command may run. A provider that takes the connection and never answers would hold the
 * scan until the job's own limit cancels it, and a cancelled job keeps no issue: this limit is
 * below that one (30 minutes, `trufflehog-nightly` of audit.yml).
 */
const COMMAND_LIMIT_MS = 20 * 60 * 1000;

/**
 * @description Runs a command to its end or to the limit, keeping its standard output and dropping
 *   its standard error.
 * @param {string} command
 * @param {readonly string[]} args
 * @param {NodeJS.ProcessEnv} env
 * @param {RunOptions} [options] `limit` in milliseconds; `input`, what it reads on its standard
 *   input, which is empty without one.
 * @returns {Answer}
 */
export function runCommand(command, args, env, { limit = COMMAND_LIMIT_MS, input = "" } = {}) {
  const { status, signal, stdout, error } = spawnSync(command, args, {
    encoding: "utf8",
    env,
    input,
    killSignal: "SIGKILL",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
    timeout: limit,
  });
  const end = error === undefined ? (signal ?? `exit ${String(status)}`) : codeOf(error);
  return { status, stdout: stdout ?? "", end };
}

if (isEntryPoint(import.meta.url)) {
  const { exitCode, lines } = runGate({
    argv: process.argv.slice(2),
    run: runCommand,
    gh: createGh(),
    env: process.env,
    now: Date.now(),
  });
  process.stdout.write(lines.map((line) => `${line}\n`).join(""));
  process.exitCode = exitCode;
}
