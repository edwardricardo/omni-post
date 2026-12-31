// @ts-check
/**
 * @file verified-secrets-gate.mjs
 * @description Scans the whole history of the checkout with TruffleHog and is red when a credential
 *   in it still works at its provider, or when the scan did not cover the history.
 *
 *   WHAT IT NEVER PRINTS. The repository is public, so its job logs, artifacts and issues are too:
 *   no line names a file, a commit, a detector or a value, and TruffleHog's own output is neither
 *   printed nor kept. A red run prints how many findings there are and the command that shows them
 *   in a full clone.
 *
 *   THE VERDICT. TruffleHog exits 183 on a finding only under `--fail`, and 0 on a source it could
 *   not read unless `--fail-on-scan-errors` is given; the gate passes both and reads the report
 *   itself. A finding TruffleHog verified is a working credential. One it could not check, because
 *   the provider did not answer, leaves the scan incomplete, as does any other answer (another exit,
 *   a signal, a binary that does not start, a line that is not a finding, an exit and a report that
 *   disagree): TruffleHog hides those findings unless `unknown` is asked for. A shallow checkout is
 *   refused before the scan: it would pass on the few commits it holds.
 *
 *   ONE EXCEPTION. An unchecked finding that is a URL whose host no public name server can hold (a
 *   single label such as `db`, or a name under a reserved domain such as `db.example.com`) is
 *   counted and set aside: documents and suites are full of them and no run could ever check one. So
 *   the real password of a database behind a private name is not seen here; gitleaks reads each
 *   commit for it.
 *
 *   `--remind` keeps one issue, label `secret-scan-red`, through `lib/issue-reminder.mjs`: opened by
 *   the first red run, commented on once a day while the scan stays red, and closed by the first
 *   run that covers the history and finds nothing. TruffleHog reads content this repository does
 *   not control, so the token `gh` uses is not in its environment.
 *
 *   EXIT CODES: 0 the history was read and holds no working credential; 1 it holds at least one;
 *   2 a usage error, which scans nothing; 3 the scan is incomplete, or it is clean and the issue
 *   could not be kept.
 *
 *   Usage: `node scripts/testing/verified-secrets-gate.mjs [--remind]`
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
/** @typedef {(command: string, args: readonly string[], env: NodeJS.ProcessEnv) => Answer} Run */
/** @typedef {{ verdict: "CLEAN" | "FOUND" | "INCOMPLETE", findings: number, unchecked: number, setAside: number }} Judgement */

export const EXIT = Object.freeze({ CLEAN: 0, FOUND: 1, USAGE: 2, INCOMPLETE: 3 });

/** The exit code TruffleHog keeps for "results were found", given `--fail`. */
const FOUND_STATUS = 183;

/** The scan. `--no-update` keeps the pinned, checksummed binary from replacing itself. */
export const SCAN = Object.freeze([
  "git",
  "file://.",
  "--results=verified,unknown",
  "--json",
  "--fail",
  "--fail-on-scan-errors",
  "--no-update",
]);

/** What a reader runs in a full clone to see the findings; TruffleHog cannot read a worktree. */
const REPRODUCE = "trufflehog git file://. --results=verified,unknown --no-update";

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
 * @description Reads a finished scan.
 * @param {Answer} answer
 * @returns {Judgement} `unchecked` counts the findings nobody could check, `setAside` those whose
 *   host has no public address.
 */
export function judgeScan({ status, stdout }) {
  const lines = stdout.split("\n").filter((line) => line.trim() !== "");
  const counts = { findings: 0, unchecked: 0, setAside: 0 };
  let readable = true;
  for (const line of lines) {
    /** @type {Record<string, unknown>} */
    let finding = {};
    try {
      finding = fieldsOf(JSON.parse(line));
    } catch {
      readable = false;
    }
    if (typeof finding.DetectorName !== "string") readable = false;
    else if (finding.Verified === true) counts.findings += 1;
    else if (pointsNowherePublic(finding.Raw)) counts.setAside += 1;
    else counts.unchecked += 1;
  }
  if (counts.findings > 0) return { verdict: "FOUND", ...counts };
  const finished = status === (lines.length > 0 ? FOUND_STATUS : 0);
  const clean = finished && readable && counts.unchecked === 0;
  return { verdict: clean ? "CLEAN" : "INCOMPLETE", ...counts };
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

/**
 * @description One run of the gate.
 * @param {object} input
 * @param {readonly string[]} input.argv The arguments after the script's name.
 * @param {Run} input.run Runs `git` and `trufflehog`.
 * @param {Gh} input.gh Runs GitHub's CLI.
 * @param {NodeJS.ProcessEnv} input.env The environment the scan starts from.
 * @param {number} input.now The instant of the run, in milliseconds.
 * @returns {{ exitCode: number, lines: string[] }}
 */
export function runGate({ argv, run, gh, env, now }) {
  if (argv.some((argument) => argument !== "--remind")) {
    return {
      exitCode: EXIT.USAGE,
      lines: ["Usage: node scripts/testing/verified-secrets-gate.mjs [--remind]"],
    };
  }
  const scanEnv = Object.fromEntries(
    Object.entries(env).filter(([name]) => !TOKEN_VARIABLES.has(name))
  );
  const depth = run("git", ["rev-parse", "--is-shallow-repository"], scanEnv);
  const whole = depth.status === 0 && depth.stdout.trim() === "false";
  const scan = whole ? run("trufflehog", SCAN, scanEnv) : depth;
  /** @type {Judgement} */
  const { verdict, findings, unchecked, setAside } = whole
    ? judgeScan(scan)
    : { verdict: "INCOMPLETE", findings: 0, unchecked: 0, setAside: 0 };
  const cause = !whole
    ? "The checkout does not hold the whole history"
    : unchecked > 0
      ? `${String(unchecked)} finding(s) could not be checked with their provider`
      : `TruffleHog did not finish reading the history (${scan.end})`;
  const lines = [
    {
      CLEAN: `verified-secrets: the whole history was read and holds no working credential (${String(setAside)} URL(s) to a host with no public address set aside).`,
      FOUND: `::error title=A credential in the history still works::${String(findings)} finding(s). Revoke each one at its provider first. To see them, run in a full clone: ${REPRODUCE}`,
      INCOMPLETE: `::error title=The secret scan is incomplete::${cause}, so the history is not known to be clean. To see why, run in a full clone: ${REPRODUCE}`,
    }[verdict],
  ];
  let exitCode = EXIT[verdict];
  if (argv.length > 0) {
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
 * @param {number} [limit] In milliseconds.
 * @returns {Answer}
 */
export function runCommand(command, args, env, limit = COMMAND_LIMIT_MS) {
  const { status, signal, stdout, error } = spawnSync(command, args, {
    encoding: "utf8",
    env,
    killSignal: "SIGKILL",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "ignore"],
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
