# ADR-0036: Dependency update cadence — security immediate, a Tuesday window, a 30-day budget

- **Status**: Accepted
- **Date**: 2026-10-14
- **Decision-makers**: Maintainer
- **Consulted**: —
- **Informed**: —
- **Supersedes**: —
- **Superseded by**: —
- **Amended**: 2026-12-08, §"Amendment of 2026-12-08: the weekly window leaves a row, and a gate
  reads it" (point 3 gains two red conditions; the clock-driven gates run on a schedule; the
  follow-up unit is disposed of); 2026-12-15, §"Amendment of 2026-12-15: a pass that moves the
  portals' build compares what they emit" (point 2 gains a step before the battery of such a pass)
- **Amends**: [ADR-0018](ADR-0018-dependency-freshness-canon.md) (its "latest stable" is reached in
  a weekly window, not on the day a release matures, and its CI guard tolerates a young lag);
  the `testing-toolchain-alignment` requirement "every lag below latest mature carries a documented
  hold" (`openspec/changes/testing-refoundation/specs/testing-toolchain-alignment/spec.md`)
- **Related**: [ADR-0019](ADR-0019-pnpm-11-migration.md) (pnpm's `minimumReleaseAge`, which the
  follow-up unit adopts); tracker decisions D20, D25, D45 and D50 in the
  [Decisions log of TESTING_REFOUNDATION.md](https://github.com/edwardricardo/omni-post/blob/a72e052577f4c74903de2e7b48487daa85658c7f/docs/development/TESTING_REFOUNDATION.md#decisions-log) (removed from the tree on 2026-11-11)

## Context

Measured in the week to 2026-10-14 ([TESTING_REFOUNDATION_MEASUREMENTS.md](../development/TESTING_REFOUNDATION_MEASUREMENTS.md) §Toolchain lag, the count's history, entries 21–33):

1. **The gate goes red on the day a release matures.** `scripts/testing/holds-gate.mjs` compares
   each package of the **toolchain population** — the 50 packages listed in
   `scripts/testing/toolchain-population.json`, the set the holds gate measures — with its latest
   release past the 7-day buffer, and exits 1 on any lag no row of `SECURITY_CANON.md`
   §"Build-tool version holds" names. The only ways to stay green were a bump on the day of the
   instant or a row written before it.
2. **That made every maturity instant a unit.** The Maintainer counted nine in the week. Among those
   the log records: `knip` 6.39.0, `jscpd` 5.4.0 and `dependency-cruiser` 18.5.0 on 2026-10-07,
   `vite` 8.3.2 on 2026-10-08, `turbo` 2.11.7 on 2026-10-09, `jsdom` 30.1.2 on 2026-10-11,
   `isomorphic-dompurify` 4.5.0 and `knip` 6.40.0 on 2026-10-13, and `eslint-plugin-jsdoc` 65.2.0,
   the `@playwright/test` pair 1.64.0 and the `size-limit` pair 14.2.0 on 2026-10-14. Each took a
   bump or a row, a certification and a push. The Maintainer's words: "a never-ending loop".
3. **Twice `main` went red with nothing wrong.** `jsdom` 30.1.2 matured at 2026-10-11T09:15Z with no
   row, and the gate failed on `main` and on #549 until the bump; `isomorphic-dompurify` 4.5.0
   matured at 2026-10-13T09:29Z and the gate failed on `main` from 09:30Z until its bump. A red that
   means "a release matured an hour ago" stops meaning "something is wrong".
4. **The row written ahead of an instant could not expire.** Six rows were "pre-registered" holds
   whose text named the day the hold ended. Nothing parses a row's text: a row exempts its package
   for as long as it stands. `eslint-plugin-jsdoc` 65.2.0 matured at 2026-10-14T08:22Z and the gate
   read the lag as held by a row nobody read. The maturity watchlist added a second clock for the
   same moves: eight `hold-*` date entries due between 2026-10-07 and 2026-10-19.
5. **The Maintainer's usage budget resets on Tuesdays.** Bumps compete with the route for that budget.

## Decision

The Maintainer's four points (2026-10-14):

1. **Security floors are unchanged and immediate.** A real advisory, cross-derived from OSV,
   GitHub, the repository advisories and the changelog, raises a floor to the minimal patched
   version, measured, over the 7-day buffer when it must. It is the only dependency event that
   interrupts the route.
2. **Every other bump waits for one weekly window: every Tuesday, or the first day worked after
   it**, subject to the Maintainer's budget. One digest lists what the window can take; bumps are grouped
   by family, and each unit is certified as before. Outside the window no non-security bump is
   taken.
3. **The staleness budget is 30 days.** The holds gate goes red only when the installed version has
   been below a mature release for 30 days with no row naming it. A younger lag is reported, never
   red. Amended on 2026-12-08: fitness #59 is red on a younger lag in two cases, §"Amendment of
   2026-12-08" point 2.
4. **Scheduled rows and the watchlist's `hold-*` date entries are retired.** A row stays for a real
   hold only: a peer range that blocks the move, a measured breakage, or a recorded decision.

The design choices, stated so the Maintainer can override any of them:

- **The budget counts from the maturity instant of the OLDEST unmet stable release**: a lag turns
  red 30 days after that release matured, that is 37 days after publication, because a release
  matures 7 days after it is published. The gate prints a lag inside it as
  `lag: within budget (<n> d of 30)` and does not look it up in the table.
- **The gate refuses a row whose cells say `scheduled` or `pre-registered`**, in any case, as whole
  words, naming the word as the row spells it
  (`holds-gate: row <package> says "<word>": the words … describe a retired scheduled hold …`).
  The six scheduled rows were deleted in the same change, because each lag was inside the budget.
- **The scope is the toolchain population** (Context item 1). Production direct dependencies move by
  CVE floors and by deliberate units; the gate measures none of them, and claims nothing about
  their freshness.
- **The watchlist keeps its package entries** for versions taken inside the buffer, with their 7-
  and 14-day reviews; its `date` kind stays for contract milestones (Node 26 on 2026-10-28).
- **A follow-up unit** adds the weekly digest (one issue per window: lags with their days in budget,
  reviews due, floors inside the buffer), moves the reminder workflow to a weekly Tuesday run,
  adopts pnpm's `minimumReleaseAge: 10080` with an exclude per floor taken inside the buffer
  (ADR-0019's revisit-if), and closes the stale reminder issues.

## Rationale

- **Oldest, not newest.** A clock started by the newest release would restart on every release,
  and a package that ships weekly would never reach the budget. The oldest unmet release is the one
  that has been waiting longest.
- **Thirty days is four windows.** A missed Tuesday still leaves three before a lag needs a row, so
  the budget absorbs a week off without turning `main` red, and a lag that does reach it has been
  skipped deliberately or forgotten, both of which deserve a written reason.
- **Refusing the words, not parsing the dates.** A row with an end date that nothing reads is the
  defect of Context item 4; teaching the gate to read dates would keep the concept alive. The budget
  replaces it, and the refusal keeps it from coming back under the same name.
- **Security stays outside the window** because a floor closes a known vulnerability, and waiting a
  week for it is the risk the floors exist to remove.

## Alternatives Considered

- **Daily watching, as before.** Rejected: Context items 2–4, nine units in a week and two false
  reds on `main`.
- **A monthly window.** Rejected: batches four times larger to review and certify at once, and a
  budget near 60 days before a lag needs a reason, which hides a forgotten package for two months.
- **An informational gate with no budget.** Rejected: nothing would ever go red, and ADR-0018's
  freshness would rest on someone reading a report.
- **Bot-driven pull requests (Renovate or Dependabot).** Three configurations exist: Dependabot's
  `npm` ecosystem (weekly, Monday until this change), `.github/workflows/dependency-updates.yml`
  (a daily 06:00 UTC run that analyses `pnpm audit` and `pnpm outdated` and opens a security pull
  request after `pnpm audit fix` when the audit finds an advisory) and `.github/renovate.json`
  (`minimumReleaseAge: 7 days`, no schedule). Each opens pull requests on its own clock, and each
  pull request still needs a certified unit. This ADR names one cadence: Dependabot's `npm` day
  moves to Tuesday here; the daily workflow and Renovate's schedule are the follow-up unit's to
  align, and stay as they are until then.

## Consequences

- A toolchain package may lag for up to 30 days after a release matures (37 after it is published,
  the 7-day buffer included) with no row; a lag past that needs a row with a measured reason, or
  the gate exits 1.
- Fewer certifications: bumps arrive once a week, by family. A red on the holds gate now means a
  lag past the budget, a refused row, or an input the gate could not read.
- Inside the budget, a real hold and a lag the next window takes read the same (`within budget`).
  The summary line counts the lags three ways — W, the lags within budget; H, the lags past the
  budget held by a real row; U, the lags past the budget that no row names, each one a red — and
  prints them as:
  `N population packages measured, M below latest mature (W within budget, H held, U undocumented)`.
- `SECURITY_CANON.md` §"Build-tool version holds" lost its six scheduled rows. One row,
  `@vitejs/plugin-react`, stands only because its lag was already past the budget when the budget
  landed (5.2.0 mature since 2026-03-19); it leaves with the move the first window takes.
- The watchlist lost its eight `hold-*` date entries; their evidence is in the pull requests that
  took or retired each move (#487 and #580 among them).
- Measured when this landed: the live gate exits 0 with 14 lags (4 within budget, 10 held, 0
  undocumented). With no window at all, the first red would be `eslint-plugin-jsdoc` at
  2026-11-13T08:22:22Z. The first window is Tuesday 2026-10-20.

## Legal impact

None: internal tooling. No personal data, cookie or storage key, OAuth scope, recipient,
retention period, acceptance record or controller role changes; the policy governs when
development dependencies move, and production dependencies keep their CVE floors.

## Support impact

`none for dependency-update-cadence — no support document under docs/support/ lists the paths this
decision touches (scripts/testing/, docs/security/SECURITY_CANON.md, .github/)`

## Deployment impact

`none — a CI step's tolerance changes (the holds step of fitness.yml accepts a lag younger than
the budget); no repository variable or secret, runtime variable, external account or
post-deployment check is added, changed or retired`

## Revisit if

- The population widens to production direct dependencies: the budget and the window are then
  re-decided for code that ships.
- The Maintainer's budget day moves: the window moves with it.
- A lag reaches the budget twice in a row for the same package: the window is not keeping up, and
  the row needs a real reason or the package a deliberate unit.
- A row that schedules a move comes back in other words: the refusal is widened, never relaxed.
- The follow-up unit adopts `minimumReleaseAge`: its excludes are measured against this budget.

## Risks and Mitigations

| Risk                                                     | Mitigation                                                                                                    |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| A scheduled row returns                                  | The gate refuses `scheduled` and `pre-registered`; a row phrased without them is review's to read             |
| A regression in a new release goes unnoticed for 37 days | Security floors stay immediate; the weekly digest lists every lag with its days in budget                     |
| An untried major reaches the budget                      | A real row with a measured reason, as `vitest` 5 has: a recorded decision, and a remove-when that can fire    |
| A window is missed                                       | Thirty days is four windows; the gate goes red only after the fourth                                          |
| Production dependencies drift with no gate               | Stated as the scope's limit; CVE floors still cover them, and widening the population is a revisit-if trigger |

## References

- [ADR-0018](ADR-0018-dependency-freshness-canon.md) — the freshness canon this amends
- [ADR-0019](ADR-0019-pnpm-11-migration.md) — pnpm 11, and the `minimumReleaseAge` revisit
- Measurements: [TESTING_REFOUNDATION_MEASUREMENTS.md](../development/TESTING_REFOUNDATION_MEASUREMENTS.md) §Toolchain lag (the
  count's history, entries 21–33)
- Tracker: [TESTING_REFOUNDATION.md](https://github.com/edwardricardo/omni-post/blob/a72e052577f4c74903de2e7b48487daa85658c7f/docs/development/TESTING_REFOUNDATION.md) §Gates row "Testing toolchain holds", decisions D20, D25, D45 and D50
- Canon: [SECURITY_CANON.md](../security/SECURITY_CANON.md) §"Build-tool version holds & dated-debt
  overrides"
- Contract: `openspec/changes/testing-refoundation/specs/testing-toolchain-alignment/spec.md`,
  requirement "A lag older than the 30-day budget carries a documented hold"
- Code: `scripts/testing/holds-gate.mjs` and its suite
  `apps/api/tests/unit/scripts/holdsGate.test.ts`; `scripts/testing/maturity-watchlist.json`;
  `.github/workflows/fitness.yml` (step "Testing toolchain holds"); `.github/dependabot.yml`
- Maintainer decision: 2026-10-14, engram #1613

## Amendment of 2026-12-08: the weekly window leaves a row, and a gate reads it

The Maintainer's decision of 2026-12-02. Measured before it: the windows of 2026-11-24 and
2026-12-01 were not run, nothing triggered them, and on 2026-12-02 the holds gate went red on
`main`.

1. **Point 2 gains a record.** Each window leaves one row under
   `scripts/testing/dependency-window-history/`, written by
   `node scripts/testing/dependency-window-gate.mjs --record` from the holds gate's measurement:
   every lag that was mature when the week opened, with its days in the budget, and the pull
   request that takes it or the reason it is left and the hold row that covers it. A row is never
   rewritten; a correction is a new row that supersedes it by name.
2. **Point 3 is amended.** "A younger lag is reported, never red" now reads: a younger lag is
   reported, and fitness #59 (`pnpm check:dependency-window`) is red in two cases. The window was
   missed: a week, opened on Tuesday 00:00 UTC, reaches Thursday 00:00 UTC with a lag that was
   mature at its opening and no row dated inside it. The last window passed a lag by: the newest
   row leaves, with no open pull request and no hold row, a lag that was 23 days or more into its
   budget when that row's week opened, a lag whose budget ends before the next window opens. The
   30-day budget and the holds gate's own red are unchanged.
3. **"Every Tuesday, or the first day worked after it" is read as Tuesday and Wednesday, in UTC.**
   A machine cannot tell a day worked, so the window has those two calendar days, one constant of
   the gate (`GRACE_DAYS`).
4. **The risk "A window is missed" changes.** Its mitigation was "Thirty days is four windows; the
   gate goes red only after the fourth". It is now: fitness #59 is red from the Thursday of the
   missed week. A week off therefore turns `main` red while a mature lag stands, which the rationale
   "Thirty days is four windows" said the budget absorbed.
5. **The clock-driven gates are looked at before work starts and on a schedule.** `pnpm check:red`
   runs the five gates a tree nobody changes can still turn red (the audit, the holds gate, the
   maturity watchlist, `pnpm dedupe --check` and fitness #59) on the checkout it runs in and prints
   one line each; it is run on `main` before a pending pull request is started or resumed, and the
   line of the turn-start hook reports what its last local run measured.
   `.github/workflows/clock-gates.yml` runs the same command four times a day and keeps one issue
   per red gate. Each gate still runs on every push and pull request: the schedule is a signal,
   never the only holder.
6. **The follow-up unit is disposed of.** The weekly digest is dropped: the row, `pnpm check:red`
   and the turn-start line carry what it listed. The reminder keeps its three firings a day, since
   its issues are per review and not per window. pnpm's `minimumReleaseAge: 10080` is owned by the
   plan row PNPM-MINIMUM-RELEASE-AGE-STAYS-ZERO. The stale reminder issues were the subject of
   MATURITY-REMINDER-ORPHANS-ISSUES, closed by #1049. Dependabot's three entries wait seven days
   for a release (`cooldown: default-days: 7`), the maturity buffer the holds gate measures. For the
   `docker` entry Dependabot applies it only where the registry gives it a publication date, Docker
   Hub: the `node` build image waits, and the distroless runtime image on `gcr.io` does not (the plan
   row DEPENDABOT-SKIPS-THE-COOLDOWN-FOR-THE-RUNTIME-IMAGE). Dependabot opens no security update for
   Docker, so a base image that carries a fix that cannot wait is pinned by hand
   (`docs/deployment/base-images.md`, "How to extend", item 2). Its security updates are on for the
   repository's npm and GitHub Actions dependencies since 2026-12-04, and a cooldown never delays
   one. The daily workflow
   `.github/workflows/dependency-updates.yml` and the Renovate configuration `.github/renovate.json`
   left the tree (the Maintainer's decision of 2026-12-04): the workflow applied nothing and counted
   no advisory, and Renovate never acted on the repository; Dependabot proposes the updates, and the
   scheduled red check reports an advisory. No workflow reads the secrets `DEPENDENCY_UPDATE_TOKEN`
   and `SLACK_WEBHOOK` any more: where they exist, they are deleted in the repository's settings and
   the personal access token behind the first is revoked.

## Amendment of 2026-12-15: a pass that moves the portals' build compares what they emit

The Maintainer's decision of 2026-12-09. Measured before it: the move of `dependency-cruiser`
from 18.7.2 to 18.9.0 (#1045) moved the lockfile's one `enhanced-resolve`, which the portals'
build resolves through `webpack` and `@tailwindcss/node`, and the family's checks built no portal;
the toolchain pass of the window of 2026-12-08 compared the two builds of both portals by hand and
found every script renamed by the patch of a test tool that `next` declares as an optional peer
(the plan rows ENHANCED-RESOLVE-MOVED-BY-A-TOOLCHAIN-FAMILY-IS-ON-THE-PORTAL-BUILD and
PLAYWRIGHT-BUMP-REKEYS-NEXT-AND-CHANGES-EVERY-EMITTED-SCRIPT).

1. **Point 2 gains a step.** A dependency pass that moves a package the build of the portals uses
   (`pnpm why <name> --filter @apps/admin --filter @apps/client` prints a path to it) builds both
   portals at its base and at its tip, in one worktree, and compares what they emit before its
   battery runs. The size check CI runs after publication, the `size-limit` job of
   `.github/workflows/audit.yml`, is not taken as enough: it says how much the portals weigh, not
   whether what they ship changed. `scripts/testing/portal-build-compare.mjs` makes the comparison
   (its suite: `apps/api/tests/unit/scripts/portalBuildCompare.test.ts`), and the cadence section of
   `docs/technical/DEPENDENCIES.md` gives its commands in order.
2. **What is compared.** Every file of each portal's `.next/static`, of every extension, by its
   path and its bytes, built as that job builds: its command plus `--force`, its four dummy
   variables, and no other value of the caller's environment but `PATH` and `HOME`, so neither
   `NODE_OPTIONS` nor `CI` reaches the build; and the job's size-limit figures. A portal that holds
   an environment file Next loads into a production build (`.env`, `.env.production`, `.env.local`,
   `.env.production.local`) is not built, since its public values would land in what is compared.
   A file that differs only in four identifiers is reported as differing in identifiers only,
   never as identical: the debug id Sentry injects, the names of the emitted files, the record's
   own commit where Sentry is given it as its release, and Turbopack's module ids, read from the
   syntax of each script, an id masked only where the build declares it or its runtime's own calls
   name it. A value both records hold is never masked, and a renaming is one for the whole portal,
   or every file that disagrees with it is reported as changed; one-letter names the minifier chose
   are not masked. The directory Next names after each build's id, which it draws on every build,
   is read as one directory.
3. **What is not compared.** `.next/server`. Each build draws the key that encrypts its Server
   Actions and writes it there (`server-reference-manifest.json`), which a record must not copy;
   it also holds the build id inside page and payload files, and source maps.
4. **What each exit code asks.** 0: every file and every figure is equal, and there is nothing to
   read. 1 between the two records of the tip: the build is not repeatable, and a comparison with
   the base is worthless. 1 between base and tip: the reader reads each file named and says in the
   pull request what changed and why, before the battery runs. 2, from either mode: it did not
   measure, or its usage was wrong, and the step is not done.
