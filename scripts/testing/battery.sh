#!/usr/bin/env bash
# The full local battery: every local gate, run on one commit, with the verdict
# written where a hook can read it. A line on stdout cannot be checked once it
# has scrolled by, so the verdict goes to
#   <main repository>/.claude/state/battery/<full sha>.json
# through scripts/testing/battery-state.mjs, so that the decision to push can
# rest on the verdict for the exact commit being pushed.
#
# Usage: scripts/testing/battery.sh [--static] [--list] [<worktree>]
#   <worktree>        repository to certify; default: the one holding the
#                     current directory. The steps are always this script's own.
#   --static          run the static steps alone and certify nothing (below).
#   --list            print the names of the steps the chosen mode would run,
#                     one per line, in order, and run nothing; it needs neither
#                     a clean tree nor the environment file.
#   BATTERY_ENV_FILE  environment for the database and queue steps of a full
#                     run; default: .env.test in the MAIN repository root,
#                     because a linked worktree has none of its own.
#   BATTERY_OUT       log directory of a full run; default:
#                     .claude/state/battery-logs/<sha> in the main repository
#                     root.
#   BATTERY_STEP_TIMEOUT  seconds one gate may run; default 3600. A gate that
#                     exceeds it is killed and recorded as a failing step (exit
#                     124), so a hung gate turns the verdict RED instead of
#                     leaving the battery waiting with no verdict at all.
#
# Every step that compares the branch with a base gets one commit, the merge base
# of HEAD and origin/main, which this script computes once and hands over; a
# FITNESS_BASE_REF of the caller's is not read, so no caller can choose what a
# branch is compared with. The state file records it. With no merge base the
# battery refuses to start.
#
# Exit codes: 0 GREEN, 1 RED, 2 the battery refused to start.
#
# Every step is declared once, below, with its kind: `static` when it needs no
# test environment (no database, no Redis, no browser) and runs no product test
# suite, `suite` otherwise. A full run runs every step, and none can be skipped.
# `--static` runs the static steps alone, each with the command the full run
# gives it and in the full run's order, so that a red static gate costs minutes
# before a full battery is spent on it.
#
# No gate runs twice. The numbered fitness checks are the one step `fitness`,
# which runs every numbered step of .github/workflows/fitness.yml; a gate that
# is one of them has no step of its own here, and its result is a line of
# fitness.log, whose last line the battery repeats.
#
# What the suite steps run:
#   scripts    the suites of the repository's own scripts and gates,
#              apps/api/tests/unit/scripts/, under vitest.scripts.config.ts
#   packages   every workspace package's suite, by the command of CI's Package
#              Tests job, but for the packages another step runs
#   api        the API's unit suite, under vitest.config.ts
#   repeat     every Vitest file the branch adds or modifies, ten times, or fewer
#              for a slow one: where a test that fails once in a while enters
#   tier       the node:test services tier
#   the rest   the stories and the suites their names say
#
# steps.tsv holds one row per step, in order:
#   <step> TAB <exit code> TAB <seconds>
#
# A static run certifies nothing:
#   - it neither requires nor reads the environment file;
#   - it accepts a dirty tree, and then says how many paths differ and what
#     such a run does not cover: among the fitness steps, #47 (JSDoc) checks only
#     the files changed in commits, and #52 (the test ledger) and #53 (the
#     artifact language) list files with git ls-files, so neither sees an
#     untracked file;
#   - its logs go to .claude/state/battery-static-logs/<sha> in the main
#     repository root, never to BATTERY_OUT or a full run's directory;
#   - it writes no verdict: battery-state.mjs is never called;
#   - battery-static.mjs judges its logs by the full verdict's own rules
#     (battery-verdict.mjs) and writes nothing either: the run is GREEN only
#     when every step declared static, and no other, is recorded with exit 0 and
#     its log, and no log holds a warning line; on
#     RED it prints each warning line with its log and line.
# So a static GREEN predicts the static steps' part of the full verdict: their
# exit codes and the warning rule. It predicts nothing about the suite
# steps, what the verdict derives from them (the reports of `api` and `scripts`
# and their unhandled errors), or a tree changed during the run, which it does not check.
# Its last line is `STATIC GREEN` or `STATIC RED`, with the number of steps and,
# on RED, the failing steps and the logs that hold warning lines. Exit codes: 0
# GREEN, 1 RED, 2 the run refused to start.
#
# A warning anywhere in any log makes the verdict RED. There is no allowlist and
# no waiver: a warning is fixed, and the state file lists each one as evidence of
# why the verdict is RED.
#
# No `set -e`: a failing step must not stop the run, because the verdict needs
# every gate's result, not only the first failure.
#
# The battery installs offline and never downloads a browser. The two stories
# steps run in Playwright's Chromium, each through the playwright its own portal
# resolves. While both portals resolve the same playwright driver, one install
# serves both; a one-time prerequisite per machine, through either portal:
#   pnpm --filter @apps/client exec playwright install chromium
# A missing browser fails that step loudly; it is never fetched mid-run.
set -uo pipefail

# The number of steps declared below. The verdict holds steps.tsv to the declared
# names; this number holds the declarations themselves, so a step that is dropped
# or added without a decision to change it stops the battery before any gate runs.
PLANNED_STEPS=27

USAGE="usage: scripts/testing/battery.sh [--static] [--list] [<worktree>]"
usage() {
  echo "$USAGE" >&2
  exit 2
}
STATIC=0
LIST=0
HAS_WORKTREE=0
WORKTREE=
for arg in "$@"; do
  case "$arg" in
    --static)
      [ "$STATIC" -eq 0 ] || usage
      STATIC=1
      ;;
    --list)
      [ "$LIST" -eq 0 ] || usage
      LIST=1
      ;;
    -*)
      echo "battery: unknown flag: $arg" >&2
      usage
      ;;
    *)
      [ "$HAS_WORKTREE" -eq 0 ] || usage
      HAS_WORKTREE=1
      WORKTREE=$arg
      ;;
  esac
done

# step <kind> [-C <dir>] <name> <command...>
# Runs one gate with its output in <log dir>/<name>.log, records its exit code
# and its seconds in steps.tsv, and echoes them. The command runs in a subshell,
# so `-C` moves only the gate, never the battery. `timeout` bounds the gate: on
# expiry it signals the gate's whole process group (TERM, then KILL 30 seconds later) and
# the step is recorded with exit 124, so the remaining gates still run.
# <kind> is `static` or `suite` (see the header) and is required, so a step
# cannot be added without saying which modes run it. A static run skips a suite
# step, and a listing prints the step's name instead of running it.
step() {
  local kind=$1
  shift
  case "$kind" in
    static | suite) ;;
    *)
      echo "battery: a step declaration starts with '$kind'; each step declares 'static' or 'suite' before its name" >&2
      exit 2
      ;;
  esac
  local dir=.
  if [ "$1" = "-C" ]; then
    dir=$2
    shift 2
  fi
  local name=$1
  shift
  if [ "$STATIC" -eq 1 ] && [ "$kind" = suite ]; then
    return 0
  fi
  if [ "$LIST" -eq 1 ]; then
    echo "$name"
    return 0
  fi
  local started=$SECONDS
  (cd "$dir" && timeout --kill-after=30 "$STEP_TIMEOUT" "$@") >"$OUT/$name.log" 2>&1
  local code=$? seconds=$((SECONDS - started))
  printf '%s\t%s\t%s\n' "$name" "$code" "$seconds" >>"$OUT/steps.tsv"
  if [ "$code" -eq 124 ]; then
    echo "$name exit=$code ${seconds}s (timed out after ${STEP_TIMEOUT}s)"
  else
    echo "$name exit=$code ${seconds}s"
  fi
}

# The battery's steps, in order: the one place each step and its command are
# written, for every mode.
battery_steps() {
  step static install pnpm install --frozen-lockfile --offline
  step static hooks python3 -m unittest discover -s .claude/hooks-py/tests -t .claude/hooks-py
  # At `low`, one level under CI's Security Audit: no other gate turns red on a low advisory.
  step static audit pnpm audit --audit-level low
  step static holds node scripts/testing/holds-gate.mjs
  step static engines node scripts/testing/engines-node-gate.mjs
  step static lint pnpm lint --max-warnings 0
  step static format pnpm format:check
  # The typecheck CI runs: every package and the four apps. A build of the root
  # project references alone covers six packages and none of the apps. One task
  # at a time, because the api typecheck needs about 6 GB of heap on its own and
  # two such compilers side by side exhaust a 9 GB machine; turbo hands
  # NODE_OPTIONS to its tasks in strict environment mode.
  step static typecheck env NODE_OPTIONS=--max-old-space-size=6144 pnpm exec turbo run typecheck --concurrency=1
  step static syncpack pnpm exec syncpack lint --dependency-types prod,dev,peer,overrides
  # The dedupe gate of CI's Dependency Consistency job: without it only CI sees a
  # flattenable duplicate, after a push (measured on pull request #408). CI's job runs
  # it with no metadata cache, and on a machine's own cache the check passes a lockfile
  # that lacks a deprecation the registry added since, so the step reads it through the
  # red check's reading of that one gate, on an empty cache directory made for the run;
  # the red check owns that reading, and this step does not restate it.
  step static dedupe node scripts/testing/red-check.mjs --gate dedupe
  step static knip node scripts/knip-ratchet.mjs
  # The duplicate-code gate of CI's code-quality job: it fails a new clone and a
  # stale baseline entry, and without it here only CI would see either.
  step static duplicates pnpm check:duplicates
  # The story gate of the same job: each component root's count of components
  # without a sibling story must equal its committed baseline, so a new component
  # without a story fails it and so does a baseline left above the tree.
  step static stories-gate pnpm check:stories
  # The architecture gate of audit.yml: dependency-cruiser's layer rules and its
  # `no-circular` cycle check over one resolved import graph. Its `warn`-severity
  # rules print `warn` lines, which this battery reads as RED.
  step static architecture pnpm check:architecture
  # Every numbered step of .github/workflows/fitness.yml, read from the workflow and run as it
  # writes it, so a violation CI would find on the pull request is found before the push. A step
  # that compares with a base gets the merge base of HEAD and origin/main, the local counterpart
  # of the pull request's base. The tip of origin/main
  # would not do: on a branch that lags it, a gate would read the main branch's later rows as
  # deleted and its later falls as rises. A change that appears only once the main branch is merged
  # is seen by CI, and here only once the branch takes the main branch. Two steps read the network,
  # as in CI: #59 the registry, and GitHub through `gh`. #60 builds one TypeScript program of the
  # whole tree and needs about 7 GB.
  step static fitness node scripts/testing/fitness-steps.mjs --base "$BASE"
  # The step's own summary, which names each numbered step that did not pass; the gate is its exit code.
  if [ "$LIST" -eq 0 ]; then
    tail -n 1 "$OUT/fitness.log"
  fi
  # Every story of a portal as a vitest browser test in headless Chromium: it renders,
  # its play function runs, and axe at `error` and the console contract can fail it.
  # The preflight turns a missing browser into a one-line verdict instead of a
  # Playwright stack trace deep in the run; nothing is downloaded either way.
  # Quoting, outside in: the step runs `bash -c "<double-quoted>"`, which expands
  # STORIES_PREFLIGHT once; node then receives the single-quoted JavaScript whole.
  # The probe's own error (an ENOENT naming the missing binary) stays on stderr,
  # followed by the remedy, so an unrelated failure is never mislabelled. The
  # remedy installs through the portal the probe ran in, so it names the browser
  # that step looked for even if the portals' playwright versions part.
  local STORIES_PREFLIGHT='require("fs").accessSync(require("playwright").chromium.executablePath())'
  # Each story run starts with its portal's Storybook dependency cache deleted, as in CI, which
  # keeps no such cache: a cache built before a story's first import of a dependency makes the
  # dependency optimizer reload the browser mid-run, and every story loading at that moment fails.
  # The path is the portal directory each declaration below writes as a literal, relative to the
  # worktree's root, where the step runs; a failed deletion fails the step before any story runs.
  # The command of one portal's stories step: $1 is its pnpm filter, $2 the step's name, $3 the
  # portal's directory.
  stories_command() {
    printf '%s' "pnpm --filter $1 exec node -e '$STORIES_PREFLIGHT' || { echo '$2: the Playwright Chromium probe failed (see the error above); if the browser is missing, run: pnpm --filter $1 exec playwright install chromium' >&2; exit 1; }; rm -rf -- '$3/node_modules/.cache/storybook' || exit 1; exec pnpm --filter $1 test:stories"
  }
  step suite stories bash -c "$(stories_command @apps/client stories apps/client)"
  step suite stories-admin bash -c "$(stories_command @apps/admin stories-admin apps/admin)"
  # The suites of the scripts and gates themselves.
  step suite -C apps/api scripts pnpm exec vitest run --config vitest.scripts.config.ts \
    --reporter=default --reporter=json --outputFile.json="$OUT/scripts.json"
  # The errors/ rules' own suite: each rule's RuleTester cases, each rule run over the other
  # rules' sites, and the plugin's entry.
  step suite errors-plugin pnpm --filter @packages/eslint-plugin-errors test
  # Every other workspace package's suite, by the command of CI's Package Tests job. --force takes
  # no result from turbo's cache, for the suites and for the builds they stand on; the two log
  # flags write each package's output whole and unprefixed, which is how the verdict reads vitest's
  # lines and the application's own records. A package with a step of its own is filtered out.
  step suite packages pnpm exec turbo run test --continue --force --log-order=grouped \
    --log-prefix=none '--filter=!@apps/api' '--filter=!@apps/admin' '--filter=!@apps/client' \
    '--filter=!@apps/workers' '--filter=!@packages/api-common' \
    '--filter=!@packages/eslint-plugin-errors'
  step suite api-common pnpm --filter @packages/api-common test
  step suite workers pnpm --filter @apps/workers test
  # The two portals' unit suites (vitest + jsdom), the commands of CI's Frontend
  # Tests job in its order: admin, then client. Without them a commit this battery
  # certifies GREEN had run neither portal's unit tests, only their stories.
  step suite admin pnpm --filter @apps/admin test
  step suite client pnpm --filter @apps/client test
  step suite -C apps/api api env NODE_OPTIONS=--max-old-space-size=4096 pnpm exec vitest run \
    --reporter=default --reporter=json --outputFile.json="$OUT/api.json"
  # A test that passes once and fails once is a failure, and only a repeated run can see it. The
  # tests the branch writes are where one enters.
  step suite repeat env NODE_OPTIONS=--max-old-space-size=4096 node scripts/testing/battery-repeat.mjs --base "$BASE"
  step suite -C apps/api tier env TIER=pr-integration bash scripts/run-tests.sh
  # Shows the tier's totals to the reader; it is not a gate. The gate is the tier
  # step's exit code above, and apps/api/scripts/run-tests.sh already fails on its
  # own when a tier collects zero tests. Only a full run has run the tier step.
  if [ "$LIST" -eq 0 ] && [ "$STATIC" -eq 0 ]; then
    grep '^TOTAL' "$OUT/tier.log" || echo "tier: tier.log carries no TOTAL line to show; the tier step's exit code above is its result"
  fi
}

# Every mode first walks the declarations as a listing: --list prints that walk,
# and a run starts only once every declaration has named its kind, so a
# malformed one refuses the run before any gate has run. The walk runs no gate,
# but it expands each declaration's arguments as the shell does, and some name a
# file in the log directory or the base, which no run has chosen yet.
OUT=
BASE=
PLAN=$(
  LIST=1
  battery_steps
) || exit 2
DECLARED=$(
  LIST=1
  STATIC=0
  battery_steps | wc -l
) || exit 2
if [ "$DECLARED" -ne "$PLANNED_STEPS" ]; then
  echo "battery: $DECLARED steps are declared and PLANNED_STEPS says $PLANNED_STEPS" >&2
  exit 2
fi
# The names, for the verdict: one argument, comma-separated.
PLAN_NAMES=${PLAN//$'\n'/,}
if [ "$LIST" -eq 1 ]; then
  printf '%s\n' "$PLAN"
  exit 0
fi

# Every gate runs under `timeout`. It ships with GNU coreutils and is absent
# from a stock macOS, where every step would otherwise record exit 127 and the
# verdict would say nothing about why.
if ! command -v timeout >/dev/null 2>&1; then
  echo "battery: 'timeout' is not on PATH; every gate runs under it, so a hung gate is killed and recorded as a failing step instead of leaving the battery without a verdict" >&2
  echo "battery: it ships with GNU coreutils (on macOS, Homebrew's coreutils provides it in its libexec/gnubin directory)" >&2
  exit 2
fi
if [ "$HAS_WORKTREE" -eq 1 ]; then
  cd "$WORKTREE" || { echo "battery: cannot enter $WORKTREE" >&2; exit 2; }
fi
WT=$(git rev-parse --show-toplevel) || { echo "battery: $PWD is not inside a git repository" >&2; exit 2; }
cd "$WT" || exit 2

# The state lives in the MAIN repository root, shared by every linked worktree,
# so a verdict recorded from one worktree is visible from all of them.
COMMON_DIR=$(git rev-parse --path-format=absolute --git-common-dir) || exit 2
MAIN_ROOT=$(dirname "$COMMON_DIR")
STATE_DIR=$MAIN_ROOT/.claude/state

# A static run neither requires nor reads the environment file: no static step
# needs a database, a queue or a browser.
if [ "$STATIC" -eq 0 ]; then
  ENV_FILE=${BATTERY_ENV_FILE:-$MAIN_ROOT/.env.test}
  if [ ! -f "$ENV_FILE" ]; then
    echo "battery: environment file not found: $ENV_FILE" >&2
    echo "battery: it must define DATABASE_URL, MIGRATE_DATABASE_URL, SHADOW_DATABASE_URL and REDIS_URL; BATTERY_ENV_FILE names another file" >&2
    exit 2
  fi
fi

# Digits only, and greater than zero once read as decimal: `timeout` takes a
# zero duration (`0`, `00`, …) as "no limit", which would switch the bound off
# while looking like a setting.
STEP_TIMEOUT=${BATTERY_STEP_TIMEOUT:-3600}
case "$STEP_TIMEOUT" in
  '' | *[!0-9]*)
    echo "battery: BATTERY_STEP_TIMEOUT must be a positive number of seconds, got '$STEP_TIMEOUT'" >&2
    exit 2
    ;;
esac
if [ "$((10#$STEP_TIMEOUT))" -le 0 ]; then
  echo "battery: BATTERY_STEP_TIMEOUT must be a positive number of seconds, got '$STEP_TIMEOUT'" >&2
  exit 2
fi
STEP_TIMEOUT=$((10#$STEP_TIMEOUT))

# A battery certifies a commit, so it refuses a tree that is not that commit. A
# static run certifies nothing and also serves before a commit, so it only says
# what a dirty tree leaves uncovered.
if ! START_STATUS=$(git status --porcelain); then
  echo "battery: git status failed in $WT" >&2
  exit 2
fi
if [ -n "$START_STATUS" ]; then
  if [ "$STATIC" -eq 0 ]; then
    echo "battery: the tree is not clean, and a battery certifies a commit:" >&2
    printf '%s\n' "$START_STATUS" >&2
    exit 2
  fi
  CHANGED_PATHS=$(printf '%s\n' "$START_STATUS" | wc -l)
  echo "battery: static run on a tree with $CHANGED_PATHS changed path(s); of the fitness steps, #47 checks only the files changed in commits, and #52 and #53 list files with git ls-files, so neither sees an untracked file" >&2
fi
SHA=$(git rev-parse HEAD) || exit 2
TREE=$(git rev-parse 'HEAD^{tree}') || exit 2
if ! BASE=$(git merge-base HEAD origin/main); then
  echo "battery: HEAD and origin/main have no merge base in $WT, so there is nothing to compare the branch with" >&2
  exit 2
fi

if [ "$STATIC" -eq 0 ]; then
  set -a
  # shellcheck source=/dev/null
  source "$ENV_FILE" || { echo "battery: $ENV_FILE could not be sourced" >&2; exit 2; }
  set +a
fi

# A static run never takes BATTERY_OUT: a caller-chosen directory could be a
# full run's, and a static run must neither overwrite a full run's evidence nor
# be mistaken for it.
if [ "$STATIC" -eq 1 ]; then
  OUT=$STATE_DIR/battery-static-logs/$SHA
else
  OUT=${BATTERY_OUT:-$STATE_DIR/battery-logs/$SHA}
fi
mkdir -p "$OUT" || { echo "battery: cannot create the log directory $OUT" >&2; exit 2; }
OUT=$(cd "$OUT" && pwd -P) || exit 2
# A previous run's logs must not leak into this verdict. Only the kinds of file
# this script writes are removed: BATTERY_OUT may name any directory, and a
# recursive delete of a caller-chosen path is never safe. The verdict reads no
# other kind, so the guarantee is the same.
rm -f -- "$OUT"/*.log "$OUT"/*.json "$OUT/steps.tsv"

STARTED_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
date -u
git rev-parse --short HEAD

battery_steps

# A static run ends here, before the verdict: it writes no state file, so
# nothing it reports can stand for a full run's certification. Its logs are
# judged by battery-static.mjs with evaluateBattery, the full verdict's own
# rules from the worktree's battery-verdict.mjs (the module a full run of this
# worktree would use), so a warning the full battery would refuse turns this
# run RED too. Neither module writes: the state file is battery-state.mjs's to
# write, and it is not called. The expected steps are the static plan's,
# and no tree-change check is passed, because a static run accepts a dirty tree.
if [ "$STATIC" -eq 1 ]; then
  date -u
  echo "static logs: $OUT"
  # PLAN_NAMES is the listing of THIS mode: the walk above ran with STATIC set, where
  # `step` skips a suite step before it prints, so these are the static steps.
  # This script owns the promise of a STATIC last line: the module's output is
  # passed through, and it stands only when its last line agrees with its exit
  # code. A module that is missing, does not parse, prints nothing or disagrees
  # with itself ends the run RED, never on an exit 0 a caller would read as a pass.
  STATIC_REPORT=$(node scripts/testing/battery-static.mjs "$OUT" "$PLAN_NAMES")
  STATIC_CODE=$?
  [ -z "$STATIC_REPORT" ] || printf '%s\n' "$STATIC_REPORT"
  case "$STATIC_CODE:${STATIC_REPORT##*$'\n'}" in
    "0:STATIC GREEN"*) exit 0 ;;
    "1:STATIC RED"*) exit 1 ;;
  esac
  echo "STATIC RED: battery-static.mjs exited $STATIC_CODE without a last line that matches its exit code, so no static result stands; a static run certifies nothing"
  exit 1
fi

# The verdict certifies the commit only if no step changed the tree or moved
# HEAD; either is reported to the verdict, which turns RED on it.
DIRTY_AT_END=0
if ! END_STATUS=$(git status --porcelain); then
  echo "battery: git status failed after the last step" >&2
  DIRTY_AT_END=1
elif [ -n "$END_STATUS" ]; then
  echo "battery: the tree changed during the battery:" >&2
  printf '%s\n' "$END_STATUS" >&2
  DIRTY_AT_END=1
fi
END_SHA=$(git rev-parse HEAD) || END_SHA=""
if [ "$END_SHA" != "$SHA" ]; then
  echo "battery: HEAD moved from $SHA to ${END_SHA:-an unreadable commit} during the battery" >&2
  DIRTY_AT_END=1
fi

date -u
node scripts/testing/battery-state.mjs \
  --out "$OUT" \
  --sha "$SHA" \
  --tree "$TREE" \
  --state-dir "$STATE_DIR" \
  --base "$BASE" \
  --expected-steps "$PLAN_NAMES" \
  --started-at "$STARTED_AT" \
  --dirty-at-end "$DIRTY_AT_END"
exit $?
