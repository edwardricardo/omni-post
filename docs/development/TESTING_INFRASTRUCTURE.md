# Testing Infrastructure

**Owner:** Platform engineering
**As of:** 2026-09-27

The one living description of how omni-post is tested: which frameworks are installed, which test files any runner reaches, what CI executes, and which gates cannot fail. It replaces [`docs/archive/testing-backlog.md`](https://github.com/edwardricardo/omni-post/blob/f89a0f519cf37679bd9d4236e120f4b7283f71ca/docs/archive/testing-backlog.md), [`docs/archive/testing-infrastructure-complete.md`](https://github.com/edwardricardo/omni-post/blob/f89a0f519cf37679bd9d4236e120f4b7283f71ca/docs/archive/testing-infrastructure-complete.md) and [`docs/archive/CI_TEST_REACH_AUDIT.md`](https://github.com/edwardricardo/omni-post/blob/f89a0f519cf37679bd9d4236e120f4b7283f71ca/docs/archive/CI_TEST_REACH_AUDIT.md), all three removed from the repository on 2026-10-17 (git history keeps them; the links are their last version). Since 2026-10-17 it also carries what stayed true in seven pages removed from the repository that day (git history keeps them; the links are their last version): the testing strategy page, [`docs/architecture/TESTING.md`](https://github.com/edwardricardo/omni-post/blob/271d05bc59ad38bb67560d4305d610fae3ea002e/docs/architecture/TESTING.md), in section 3 (how the `node:test` runner works); the chaos testing page, [`docs/architecture/chaos-testing.md`](https://github.com/edwardricardo/omni-post/blob/785fe200804209ae8d8453f2667194671fce8f4f/docs/architecture/chaos-testing.md), in section 5; the provider testing page, [`docs/architecture/provider-testing.md`](https://github.com/edwardricardo/omni-post/blob/30dc599d05aa7806762c182d63f27c6a24afa8ed/docs/architecture/provider-testing.md), in section 6; and four end-to-end guides in section 7: the client guide, [`docs/client/e2e/README.md`](https://github.com/edwardricardo/omni-post/blob/5603d6be8e89b182bfd2204387a3a87ad8c0206c/docs/client/e2e/README.md), the admin guide, [`docs/admin/e2e/README.md`](https://github.com/edwardricardo/omni-post/blob/5603d6be8e89b182bfd2204387a3a87ad8c0206c/docs/admin/e2e/README.md), the admin quickstart, [`docs/admin/e2e/QUICKSTART.md`](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/admin/e2e/QUICKSTART.md), and the admin first-run checklist, [`docs/admin/e2e/FIRST_RUN_CHECKLIST.md`](https://github.com/edwardricardo/omni-post/blob/9fddf03d1ed40e5bda6ea1ccf7de6f25bc39fc9b/docs/admin/e2e/FIRST_RUN_CHECKLIST.md). It does not yet adjudicate the other testing documents in `docs/` (`development/saga-test-suites.md`, `security/SECURITY_TESTING_FRAMEWORK.md`); where either states a version, a count or a coverage figure that this document contradicts, this document is the measured one. It records findings. The action plan that follows from them is decided separately and is not written here.

## The state in one table

Every row carries its provenance: **R** = executed on 2026-09-27 and read from the run output; **P** = counted by the read-only exploration recorded in the approved plan behind this document (glob and grep counts, not executions); **F** = measured on 2026-09-27 after that plan was written; **M** = re-measured while writing this document, with the command cited where the number appears.

| Dimension                                          | Measured                                                                                                                  | Src   |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----- |
| Vitest, full local run                             | 86 packages, 832 test files, 12,623 tests: 12,580 passed, 43 `todo`, 0 failed, 0 skipped; 8m55s wall clock                | R     |
| Test files in the pnpm workspaces                  | 942 = 832 collected by vitest + 78 node:test files named by `run-tests.sh` + 9 Playwright specs + 23 reached by no runner | P + M |
| The 20 node:test suites no runner reaches          | First run ever: 18 pass as they are, 2 fail                                                                               | R     |
| `security/tests` (outside every workspace)         | 7 files, 65 tests: 56 skipped, 6 failed, 3 passed                                                                         | R     |
| E2E in CI                                          | 0 invocations in any workflow                                                                                             | P     |
| E2E, first local runs                              | client: 3 passed, 795 failed, 36 skipped; admin: 8 passed, 29 failed                                                      | R     |
| k6 load scenarios ever executed                    | 0 of 6                                                                                                                    | P     |
| Configs that measure coverage                      | 1 of 86 (`apps/api`)                                                                                                      | P + M |
| Required checks on `main`                          | 25 in `.github/rulesets/main.json`, 20 enforced until the live protection takes them; `strict: false`                     | M     |
| Gates that cannot fail or cannot explain a failure | 5 structural defects, listed under "Gates that cannot fail"                                                               | P + F |
| `main` red on `6701be00`                           | `integration:outbox` smoke races the API's own outbox relay; the same SHA passed on re-run                                | F     |

## How these numbers were produced

The executed runs left their output in the scratchpad of the session that measured them. **Those artifacts are not in the repository and will not survive that session**; they are named here so the provenance is auditable, and every number below also names the command that re-derives it.

| Artifact (scratchpad, not committed)                                                            | Produced by                                                                                                                                                                                                                |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turbo-test-timed.log`, `.turbo/runs/3JtHML9eKFEz6bPQb3W0eMYvQ66.json` (gitignored)             | `turbo run test --force --concurrency=2 --summarize`; the log is parsed after stripping ANSI colour codes                                                                                                                  |
| `dark/SUMMARY.txt`, `dark/*.tap`, `run-dark-suites.sh`                                          | Each file in its own process: `node --conditions development --import tsx --test --test-reporter=tap --test-force-exit --test-concurrency=1 --test-timeout=60000 <file>`, Postgres and Redis up, both database URLs loaded |
| `e2e-client.log`, `pw-install.log`, `pw-deps.log`                                               | `pnpm --filter @apps/client test:e2e` against running dev servers, after installing Playwright's Chromium and its system dependencies                                                                                      |
| `e2e-admin.log`                                                                                 | The `apps/admin/playwright.config.ts` config run by hand (the package has no E2E script)                                                                                                                                   |
| `perf-db.log`, `perf-db-real.log`, `run-perf-db.sh`                                             | `pnpm perf:db` as CI runs it, and again with `NODE_OPTIONS=--conditions=development` and the repository env loaded                                                                                                         |
| `flake-blob/`                                                                                   | `vitest --merge-reports` over the `vitest-blob-1` artifact of CI run 36278618314, attempt 1 (artifact id 10918157288), in an isolated directory                                                                            |
| `types-node.log`                                                                                | `tsc --explainFiles` over four programs, counting which `@types/node` copy each one loads                                                                                                                                  |
| `ci-outbox.log`, `tenant-iso.log`, `probe-db.sh`, `applied.txt`, `ondisk.txt`, `main-runs.json` | The log of CI run 36281151728 and a read-only probe of the local database                                                                                                                                                  |
| `cfgs.txt`, `pkgs.txt`, `manifests.txt`, `scope.mjs`                                            | The config, package and manifest inventories behind the reach counts                                                                                                                                                       |
| `fitness-after-30.log`                                                                          | The 42 fitness checks run locally: 42 green on the commit that lowered the #30 baseline to 20                                                                                                                              |

## 1. Frameworks and tooling

| Tool                            | Version                                                                                                                                      | Role and reach                                                                                                                                                           | Src   |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----- |
| Vitest                          | 5.1.2 (catalog; above the CVE floors of the 5.x line: [the record](../security/DEPENDENCY_AUDIT_RECORD.md))                                  | Unit, component and hook tests. 86 configs, one independent run per package, orchestrated by turbo                                                                       | M + R |
| `@vitest/coverage-v8`           | 5.1.2                                                                                                                                        | Coverage provider, used by `apps/api` only                                                                                                                               | M     |
| `node:test`                     | Node 26 built-in since 2026-10-15; Node 24 when this document was measured on 2026-09-27                                                     | `apps/api` integration tier and `security/tests`. 108 files import it                                                                                                    | M     |
| `tsx`                           | 4.23.16 since 2026-12-27; 4.22.4 when this document was measured on 2026-09-27                                                               | Loader for every `node:test` run and for the `perf:*` scripts                                                                                                            | M     |
| Playwright (`@playwright/test`) | 1.66.1 since 2026-12-27; 1.61.1 when this document was measured on 2026-09-27                                                                | E2E. Two configs: `apps/client` declares 9 projects, `apps/admin` declares 1                                                                                             | M     |
| `@testing-library/react`        | 16.3.3 since 2026-10-02 (slice `0.9`); 16.3.2 when this document was measured on 2026-09-27                                                  | Component and hook tests in the portals                                                                                                                                  | M     |
| `jsdom`                         | 31.3.0 since 2026-12-24 (outside the weekly window, by the Maintainer's authorization); 29.1.1 when this document was measured on 2026-09-27 | DOM environment for frontend vitest runs                                                                                                                                 | M     |
| MSW                             | 3.0.13 since 2026-12-29; 2.14.6 when this document was measured on 2026-09-27                                                                | HTTP mocking. Declared by `apps/api`, `apps/client` and `packages/providers/shared`; no config wires it                                                                  | M     |
| k6                              | `grafana/k6:latest` Docker image, unpinned                                                                                                   | Load tests, 6 scenarios under `performance/k6/scenarios/`                                                                                                                | M     |
| Jest 30                         | Absent since 2026-10-02 (slice `0.11`); `jest@30.4.2` in the store on 2026-09-27                                                             | Left with `@storybook/test-runner`; only `jest-worker@27.5.1` remains — via `minimizer-webpack-plugin@5.13.0` since 2026-10-06, via `terser-webpack-plugin@5.6.1` before | P + M |
| Mutation testing                | StrykerJS 10.2.0 since 2026-12-26 (catalog); none from 2026-09-27, when PRs #307, #310 and #311 removed it                                   | `pnpm mutation`, one package at a time, over its vitest suites; no gate runs it                                                                                          | M     |

Versions above come from `pnpm-workspace.yaml` (the catalog); the store entries from `eza -d node_modules/.pnpm/<name>@*`, and the Jest row's 2026-10-02 state from parsing `pnpm-lock.yaml` (no `jest@` key; `jest-worker@27.5.1` was then declared by `terser-webpack-plugin@5.6.1` — the 2026-10-02 parent, superseded by the re-parse that follows). Re-parsed on 2026-10-06, after the admin Storybook left with its webpack builder: `terser-webpack-plugin` is gone, and `jest-worker@27.5.1` has one parent, `minimizer-webpack-plugin@5.13.0`, the minimizer of `webpack@5.111.1`, which stays only as the peer of `@sentry/webpack-plugin@5.3.0` under `@sentry/nextjs`.

### Vitest configuration

- **87 configs, 10 distinct shapes by fingerprint, zero `vite.config.*`, zero `projects:`** (P; config count and `vite.config` count re-measured with `fd -g 'vitest*.config.*' apps packages infra -E node_modules -E dist`, which takes the two portals' story configurations too).
- **The shared factory.** 82 of 87 configs import `defineWorkspaceVitestConfig` from `@packages/vitest-shared`; `apps/api`, `apps/admin` and `apps/client` import only its helpers (`buildWorkspaceAliases`, `findMonorepoRoot`); `apps/workers` imports neither and carries its own copy of `findMonorepoRoot` at `apps/workers/vitest.config.ts:10` (M, `rg` over the 86 configs). The plan also counted **24 configs that re-declare the factory's 3 defaults** — a change to those defaults in the factory does not reach them — and recorded that `apps/workers` keeps an alias map of its own (P).
- **Coverage is measured by 1 config of 86** (M: `coverage:` appears only in `apps/api/vitest.config.ts`), over **551 of 1,896 production files, 29%** (P). Its floors are literals at `apps/api/vitest.config.ts:144-151` — lines 59.7, functions 60.2, branches 49.8, statements 59.2, each a percentage, since 2026-11-02 (functions from `PR d284`, under its `decorative-demolition:2.8.4` marker; lines and branches from `PR d282d`, each under its `decorative-demolition:2.8.2d` marker; statements from `PR d282c`, under its `decorative-demolition:2.8.2c` marker; 59.7, 60.3, 49.8 and 59.2 from 2026-11-01, lines and branches from `PR d282d`, statements from `PR d282c` and functions from `PR d282b`; 59.8, 60.3, 49.9 and 59.2 earlier that day, statements from `PR d282c`, functions and branches from `PR d282b` and lines from `PR d282a`; 59.8, 60.3, 49.9 and 59.3 from 2026-10-31, functions and branches from `PR d282b`, lines from `PR d282a` and statements from `PR d281b`; 59.8, 60.4, 50 and 59.3 from 2026-10-30, lines and branches from `PR d282a` and functions and statements from `PR d281b`, which set 59.9, 60.4, 50.1 and 59.3 earlier that day; 60, 60.5, 50.3 and 59.5 from 2026-10-29, `PR cvlag`; 56.8, 57.3, 47.8 and 56.2 before) — ratcheted by `autoUpdate` and guarded by fitness #37. They were **read, not re-measured**: the 2026-09-27 run did not enable coverage. `apps/workers` and `@adapters/db-prisma` declare a `test:coverage` script with no coverage config or provider (P). The portals' `test:coverage` is `vitest --coverage` without `run` (M, the two `package.json` files).
- **`apps/api` runs in one fork**: `pool: "forks"` and `maxWorkers: 1` (`apps/api/vitest.config.ts:62`, `:75`).

### Duplicated and drifting type and tool versions

- **One vitest generation in the tree.** The lockfile holds one copy of each of `@vitest/{mocker,spy,utils,pretty-format}`, 5.1.2, one `chai`, 6.3.0, and one `tinyrainbow`, 3.2.1, and no `@vitest/expect`, `@vitest/runner` or `@vitest/snapshot`, which vitest 5 bundles into itself (M, its workspace document parsed with the `yaml` package on 2026-12-16). Storybook 11's `storybook/test` bundles `@vitest/expect`, `@vitest/spy`, `chai` and the testing-library packages instead of depending on them, so the 3.2.4 copies the plan counted next to 4.1.12, with `chai` 5.3.3 and `tinyrainbow` 2.0.0 (P), left with the 10.x family, whose `storybook` pinned `@vitest/expect` and `@vitest/spy` at 3.2.4 exactly.
- **`@types/node` triad.** Runtime Node 24 (`.nvmrc`, plus 7 pins counted by the plan); declared types 25.9.3 (catalog); a stray 26.0.0 reached through 37 transitive parents (P). `tsc --explainFiles` over `apps/api`, `apps/workers` and `packages/core/domain` loads 173 files, all from `@types/node@25.9.3`, and none from 26.0.0; `infra/prisma` printed no `@types/node` line at all (R, `types-node.log`, 11 s). The stray copy is inert for those four programs. Because 108 files import `node:test`, the types decide what the compiler accepts for the integration tier. **0 of 98 manifests declare `engines`** (M, `node` over `manifests.txt`).
- **Dead `vite` shims.** 86 dead `vite` bin shims and none of any other bin; store and lockfile agree on `jiti@2.6.1`, so the shims are the stale part; the two live shims belong to the two packages that declare `vite` (P).
- **Dependency lag.** 17 of the 18 direct dependencies in the plan's testing-tool inventory sit below their latest mature release, and 3 carry a documented reason (the Storybook family, `esbuild`, `eslint`) (P). Re-checked for vitest only: 5.1.2 installed, the newest stable release seven days old when read at 2026-12-16T04:28Z (published 2026-11-25T11:52Z; 5.2.0 is a beta) (M, the registry's `time` map).

### MSW

MSW is installed and no config wires it: none of the four `setupFiles` declared by `apps/{api,admin,client,workers}/vitest.config.ts` mentions MSW, and each MSW user starts its own server (P; M: 19 files import from `msw` and 16 contain `setupServer` or `server.listen(`, both with `rg -l`). In `apps/client/tests/integration`, **9 of 24 files stub `fetch` with `vi.stubGlobal`** (M: `rg -l -U "stubGlobal\(\s*['\"]fetch['\"]"`); the plan recorded 10, which equals the number of files calling `vi.stubGlobal` for any global — the tenth stubs `EventSource`. The providers' MSW helper, `@providers/shared/test-utils/msw-helpers`, is imported by one test file, `packages/providers/telegram/tests/TelegramAdapter.publish.msw.test.ts` (M; the plan counted 1 consumer of 12).

### Waiting and the fixed clock: `@packages/vitest-shared/determinism`

A test waits on the observable result, never on time: no `setTimeout(resolve, ms)` stands in for "the work has finished". The kit is the shared way to wait, a subpath of `@packages/vitest-shared` that imports no vitest, so vitest suites and the `node:test` tier load the same module.

| Export                                                                 | What it does                                                                                                                                                                                                                 |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `until(predicate, { description, timeoutMs = 5000, intervalMs = 10 })` | Probes `predicate`, sync or async, until it holds. At the deadline it rejects with an `Error` naming `description` (a string, or a function called only then) and the elapsed time, which fails the test in either framework |
| `untilValue(probe, options)`                                           | The same, resolving with the first answer that is neither `null` nor `undefined`                                                                                                                                             |
| `createGate()`                                                         | A one-shot gate: after `arm()`, the next `pass(read)` waits until `release()`. `reached()` resolves when that call arrives and `hasReached()` reads it; a spent gate refuses `arm()`                                         |
| `createDeferred<T>()`                                                  | `{ promise, resolve, reject, settled }`, to settle a double's pending call when the test chooses                                                                                                                             |
| `FIXED_CLOCK_ISO`, `fixedClock()`                                      | The fixed instant `2026-01-01T00:00:00.000Z`, as a string and as a new `Date`                                                                                                                                                |

The framework installs the clock, with the kit's value: vitest `vi.useFakeTimers({ now: fixedClock() })` or `vi.setSystemTime(FIXED_CLOCK_ISO)`; node:test `mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval", "setImmediate"], now: fixedClock() })`. The waiters read `Date.now()` and pause with the global `setTimeout`, so under fake timers they move only as far as the test advances the clock (`await vi.advanceTimersByTimeAsync(ms)`, or `mock.timers.tick(ms)` between awaits). Pinned by `packages/vitest-shared/tests/determinism.test.ts`.

**The lint rule.** `testing/no-fixed-time-wait` (`packages/eslint-plugin-testing`) holds this at `error` on every test file and every `__tests__` module (`eslint.config.ts`). It reports a promise that `setTimeout` resolves, a waiter imported from `timers/promises` and Playwright's `waitForTimeout`, any delay including zero; a promise is reported once, where it is built, so a `sleep()` or `settle()` helper is reported in its own body. A bare yield (`setImmediate`, `process.nextTick`) is not reported. A wait no observable result can replace carries `// fixed-wait: <kind> — <why>` on the line directly above it, separated by an em dash, with `<kind>` one of `latency-injection` (a delay inside a double that stands for a slow dependency), `clock-advance`, `interleaving`, `poll-step` and `ttl-expiry`; an unknown kind, a missing reason and a marker above no wait are reported too. On 2026-10-18 the tree holds 7 markers. The Playwright specs under `e2e/` stay out until a required check runs them. The rule's ignore list, shared with the stdout rule, skipped three dead files of `apps/api/tests` (`run.ts`, `run-with-coverage.ts`, `setup/verifyServices.ts`); WU-2.7 deleted the three files on 2026-10-29 (`PR d27`) and removed that list with them.

### A unit test starts no process

A Vitest-collected test loads no `child_process`: a spawned child's start-up cost lands inside the runner's time budget, and its result depends on what the machine has installed (DEF-84, a unit case that ran `mkdir`, `find` and `npm ls` for real, took 7.4 s in CI against Vitest's 5 s default). Code that spawns receives its process runner, and its unit test passes a double. A test that must spawn, a test of a script that runs git, node or pnpm, lives under `tests/unit/scripts/`, which has a Vitest configuration of its own, `apps/api/vitest.scripts.config.ts` (`pnpm --filter @apps/api test:scripts`), and which the battery runs as its step `scripts`; that directory is the sanctioned home, not a loophole. The lint rule `testing/no-child-process-in-unit` (`packages/eslint-plugin-testing`, at `error` in `eslint.config.ts`) holds this on the files Vitest collects, `apps/api/tests/eval/` included: it reports a value import of `node:child_process` or `child_process` (named, default, namespace or bare, a re-export, `require`, `import()`, `import x = require()`), and leaves a type-only import and the module's name passed to `vi.mock` alone. Three places are outside it: `apps/api/tests/unit/scripts/`, `packages/test-contracts/tests/` (the reach engine's collectors spawn by design) and `apps/api/tests/unit/saga/runTestsGate.behavior.test.ts` (it runs the runner itself; its siblings in `saga/` do not spawn). A directory exempts every future file in it. A unit test that imports a module which spawns on its behalf, such as a script under `scripts/testing/`, is out of a syntactic rule's reach: that is DEF-84's shape, and the seam is the only defence.

### Mutation testing: `pnpm mutation`

`node scripts/testing/mutation.mjs --package <dir>` changes the code of one workspace package, one small change (a mutant) at a time, and runs the tests that cover it. A mutant no test fails on **survived**: no test restricts that behaviour. The command prints how many mutants hold each status and the tests that cover a mutant and kill none, and leaves the report under `reports/mutation/`, which git ignores. Its one configuration is the root `stryker.config.mjs`; each package's own `vitest.config.ts` still decides its tests. It exits 0 when Stryker ran, whatever survived: it measures, and gates nothing. A run that makes no mutant, or leaves out every one it made, measured nothing and exits 3, and a glob that matches no file to mutate is refused before the run: Stryker itself only warns and ends well.

| Flag                | What it does                                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `--confirm`         | Runs the survivors again, against the package's whole suite, and counts only those that survive too. Read a survivor after it            |
| `--mutate <globs>`  | Mutates these files in place of the package's `src`, comma-separated and relative to the root. The portals, which have no `src`, need it |
| `--static`          | Adds the mutants of code that runs outside every test: on load, or in a `beforeAll` alone                                                |
| `--concurrency <n>` | How many mutants run at once, 4 by default                                                                                               |
| `--out <file>`      | Writes the report to a new file outside the tree; one that exists is refused                                                             |

**How long it takes** (measured on 2026-12-26): 20 to 25 seconds for each of `@core/accounts`, `@core/projects`, `@core/customer-auth` and `@core/application`, and 35 to 88 with `--confirm`. In `apps/api` the first run alone, with no mutant, takes about four minutes, whatever is mutated, because it runs the package's whole suite; `--confirm` runs that suite again against each survivor, so it is asked for file by file: the 63 mutants of one file and its five survivors took 31 minutes with three workers on a busy machine.

**Why a survivor is confirmed.** The first run gives a mutant only the tests seen to cover it. When one test loads something and a later one checks it, only the first covers the mutant, and it reads as a survivor although the suite kills it. The vitest runner ignores Stryker's `coverageAnalysis` option and always works this way ([its documentation](https://stryker-mutator.io/docs/stryker-js/vitest-runner), "Limitations"), so the confirmation runs vitest through Stryker's `command` runner, one process for each mutant, with the package's whole suite. The command refuses to confirm from a report that carries coverage.

**What a word of the output does not say.** `Ignored`, without `--static`, holds the code that ran outside any test, which is code run on load and also code that only a `beforeAll` calls. `refuted` says the suite did not end well with the mutant, a timeout included.

**What it cannot see.**

- The `node:test` tier: the command runs vitest alone, so code only that tier tests reads as `NoCoverage`. StrykerJS can run it through its TAP runner (plan row `7.9`).
- A test that lives in another package: 348 of the 580 mutants of `@core/customer-auth` have no coverage, because part of its tests live in `apps/api`. `--package apps/api --mutate 'packages/core/customer-auth/src/**/*.ts'` runs those.
- The tests `EXCLUDED_TESTS` leaves out, in `scripts/testing/lib/mutation-run.mjs`, each with its reason. An entry that matches no file stops the command.
- Whether an idle test is useless. It killed nothing in the files this run mutated, and may kill elsewhere, or prepare what a later test checks: it opens a reading, never a deletion (plan row `7.6`).
- Whether a survivor compiles, or changes anything. The mutants run with no type check, so one the compiler would refuse can survive, and so can one that behaves as the original does.

The runs take random secrets held in memory, a home of their own and, of the caller's shell, only the path and the temporary directory, so a test under a mutant finds no address, key or credentials file of the developer's there. No environment file reaches Stryker's copy of the tree. A run that is killed leaves that copy, `.stryker-tmp/`, behind: delete it.

## 2. Reach

| Population                                                                                            | Files | Src   |
| ----------------------------------------------------------------------------------------------------- | ----- | ----- |
| Test files in the pnpm workspaces                                                                     | 942   | P     |
| Collected by a vitest config (the 2026-09-27 run executed the same count)                             | 832   | P + R |
| `apps/api` `node:test` files named in `apps/api/scripts/run-tests.sh`                                 | 78    | M     |
| Playwright specs (`apps/client` 5, `apps/admin` 4)                                                    | 9     | P + M |
| Reached by no runner: 20 `apps/api` `node:test` suites, 2 admin fetch scripts, 1 `_template` scaffold | 23    | P     |
| Outside every workspace: `security/tests` 7, `performance/database/postgres-stress.test.ts` 1         | 8     | M     |

832 + 78 + 9 + 23 = 942. The `apps/api` split: 577 vitest files under `tests/unit` and `tests/eval`, and 98 `node:test` files, of which 78 are named by `run-tests.sh` and 20 are not (M: `fd -g '*.test.ts' tests -E /unit -E /eval` from `apps/api`, each path checked with `rg -qF` against `scripts/run-tests.sh`, the same method fitness #30 uses). `pnpm-workspace.yaml` does not list `security/` or `performance/`.

**Packages with no test config: 11 of 97**, and 10 of them have no test file at all (M, `scope.mjs`): `packages/ui`, `packages/ports`, `packages/shared`, `packages/monitoring/health-checks`, `infra/prisma`, `packages/observability/opentelemetry`, the three storage adapters `storage-azure`, `storage-gcs`, `storage-do-spaces`, and `packages/vitest-shared`. The eleventh is `packages/providers/_template` (one scaffold file). Re-measured on 2026-10-04 (`fd` for `vitest.config.*` and `*.test.ts` in each of the eleven): 7 of 97 remain. The three storage adapters gained a config and a suite each that day (`workstream/storage-adapters-wiring`, `workstream/storage-do-spaces-selection`), and `packages/vitest-shared` already carries a config and 2 test files; six of the seven have no test file at all, and `_template` keeps its one scaffold file. Their source-file counts, from the plan: `ui` 49 components consumed by both portals, `ports` 24, `shared` 17, `health-checks` 10, `infra/prisma` 7, `opentelemetry` 4. `turbo run test` only schedules packages that declare a `test` task, so none of these produce a signal of any colour. On 2026-12-03 `storage-azure` and `storage-gcs` left the tree with their suites (#1061).

**Density.** `packages/core/domain` has 183 source files (M, `fd -e ts . packages/core/domain/src`) and 4 test files (R). 50 packages have exactly one collected test file (R, and `scope.mjs` agrees); the plan recorded 45, and the difference was not reconciled.

**Dead globs.** 4 positive globs match zero files (P). Three are `testMatch` values of the client Playwright projects `accessibility` (`**/*.accessibility.spec.ts`), `visual-regression` (`**/*.visual.spec.ts`) and `performance` (`**/*.performance.spec.ts`), while the files on disk are named `a11y.spec.ts` and `visual.spec.ts` (M: `fd -g` returns 0 for each glob). In the full client run those three projects contributed no test at all (R: no output line names them; 834 tests = 6 projects × 139). No package script of `apps/client` selects one of them (read on 2026-12-26).

**Provider apiClients are unit-testable, and two families of suites anchor closed defects.** Seven `*ApiClient.writeFailFast.test.ts` suites pin behaviourally the no-write-fallback invariant that fitness #25 enforces statically, and four `*ApiClient.cacheIsolation.test.ts` suites hold the circuit-breaker cross-tenant isolation fix — the roles as recorded by the 2026-09-26 correction in the replaced [`testing-infrastructure-complete.md`](https://github.com/edwardricardo/omni-post/blob/f89a0f519cf37679bd9d4236e120f4b7283f71ca/docs/archive/testing-infrastructure-complete.md#L110); the counts re-measured (M: `fd -g` over `packages/providers` finds 7 and 4). The circuit breaker does not stand between a unit test and an apiClient.

**Skips and todos that no gate sees.** Client specs commit 6 `test.skip(` calls (`auth.spec.ts` 5, `visual.spec.ts` 1; M), and fitness #32 scans only `*.test.ts`/`*.test.tsx`. The four provider integration stubs (`linkedin`, `pinterest`, `snapchat`, `telegram`) each wrapped `it.todo` cases in `describe.todo`; vitest reported them as 4 skipped files and 43 `todo` tests (R), until WU-2.6b deleted them on 2026-10-29 (`PR d26b`).

## 3. Execution

### What CI runs

Read from `.github/workflows/{ci,production-ci,nightly,performance}.yml`; the required column from `gh api repos/edwardricardo/omni-post/branches/main/protection/required_status_checks` (M).

| Check name                                  | Workflow                             | What it executes                                                                                                                                                                          | Required |
| ------------------------------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `Test Suite (shard 1)`, `(shard 2)`         | `ci.yml`                             | `apps/api`: `vitest run --shard=N/2 --reporter=blob --coverage.enabled`; shard 1 also regenerates the OpenAPI types and checks for drift                                                  | yes      |
| `Gate Tests (shard 1)` to `(shard 3)`       | `ci.yml`                             | `apps/api`: `vitest run --config vitest.scripts.config.ts --shard=N/3`, the suites of the repository's own scripts and gates, with no coverage                                            | yes      |
| `Coverage Merge`                            | `ci.yml`                             | `needs: test`; merges the two blobs with `vitest run --mergeReports --coverage.enabled` and enforces the coverage floors                                                                  | yes      |
| `Integration Tests`                         | `ci.yml`                             | `run-tests.sh` with `TIER=pr-integration`, then boots the API and the workers and runs `TIER=live-integration`; on push and on PR alike                                                   | yes      |
| `Package Tests`                             | `ci.yml`                             | `turbo run test --continue`, excluding `@apps/api`, `@apps/admin`, `@apps/client`                                                                                                         | yes      |
| `Frontend Tests`                            | `ci.yml`                             | `apps/admin` `vitest run`; `apps/client` `vitest run`                                                                                                                                     | yes      |
| `Test and Build`                            | `production-ci.yml`                  | Tests **only on push** (`if: github.event_name == 'push'`), and then `pnpm run test`, which is `turbo run test --filter='[HEAD^1]'`: changed packages only. On a PR the job is build-only | yes      |
| `Security Audit`                            | `ci.yml` **and** `production-ci.yml` | `pnpm audit`; two different jobs emit this same name                                                                                                                                      | yes      |
| `Full test suite (cache bypassed)`          | `nightly.yml`                        | Cron 03:00 UTC: `turbo run build --force`, then `turbo run test --force`; files an issue on failure                                                                                       | no       |
| `Random order, <suite>, run <n>`            | `nightly.yml`                        | Cron 03:00 UTC: the API's unit suite and the gate suites, three runs each, files and tests shuffled by a seed the run prints; one failure files the same issue, with the replay command   | no       |
| `Database & Memory Stress` → `k6 Load Test` | `performance.yml`                    | `pnpm perf:db`, `pnpm perf:memory`; the k6 job has `needs: db-stress`                                                                                                                     | no       |

`run-tests.sh` tiers (the `TIER` comment of `apps/api/scripts/run-tests.sh`): unset runs the services tier, then the live tier; `pr-integration` runs the services tier alone, every `*.integration.test.ts` under `tests/`; `live-integration` runs the live tier alone, every `*.live.test.ts`, with a readiness probe of the API and the workers before each live file. CI runs `pr-integration` before it boots the API and the workers and `live-integration` after them, so no services suite shares the database with a running API's saga retry scan (DEF-82); `full-integration`, which ran both tiers in that one step, was removed with it. A TIER-driven run fails on any skip and on a zero-test collection. The CI run 36281151728 executed 934 `node:test` tests in `full-integration`, when the tiers were still hand-written batches (R).

CI timings, from the plan (P): the merge critical path is about 10 minutes, `Test Suite (shard 1)` 9m11s followed by `Coverage Merge` 47s; `Integration Tests` 8m01s; the nightly job 51 minutes.

### The local battery

`scripts/testing/battery.sh` runs every local gate on one commit and writes the verdict to `.claude/state/battery/<sha>.json` in the main checkout; `--static` runs the steps that need no database, queue or browser and certifies nothing, and `--list` prints the steps. The script's header holds the modes, the environment and the exit codes. Every step that compares the branch with a base gets the merge base of `HEAD` and `origin/main`, computed once by the script and recorded in the state file; a `FITNESS_BASE_REF` of the caller's is not read. No gate runs twice: a gate that is a numbered fitness check has no step of its own. What the steps that run suites and the workflow's checks do:

| Step               | What it runs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `audit` (static)   | `pnpm audit --audit-level low`: a low advisory is red here and nowhere else, since CI's `Security Audit` stops at moderate                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `fitness` (static) | Every numbered step of `.github/workflows/fitness.yml`, with the text the workflow holds (`scripts/testing/fitness-steps.mjs`). Its log gives each step's output between its name and its exit code with its seconds, and the last line, which the battery repeats, names every step that did not pass. A step it cannot run is red by name. The steps that compare with a base take the merge base of `HEAD` and `origin/main`                                                                                                                                                                                                                |
| `scripts`          | The suites of the repository's own scripts and gates, `apps/api/tests/unit/scripts/`, under `apps/api/vitest.scripts.config.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `packages`         | Every workspace package's suite, by the command of the `Package Tests` job, with no result taken from turbo's cache. A package with a step of its own (`errors-plugin`, `api-common`, `workers`, `admin`, `client`, `api`) is left out                                                                                                                                                                                                                                                                                                                                                                                                         |
| `api`              | The API's unit suite, once, under `apps/api/vitest.config.ts`, which holds the coverage floors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `repeat`           | Every test of every Vitest file the branch adds or modifies, under the configuration that collects the file (`scripts/testing/battery-repeat.mjs`, Vitest's `--repeats`). The number of runs falls with what the file took in the first: 10 in total up to 60 s, 5 up to 180 s, 3 above, and the log prints it for each. A test file that did not change and names a changed helper, fixture or setup file runs three times. The runs are split between two processes, so a file's own `beforeAll` and imports get two samples, and the log says both counts and why one is under ten. A changed file another runner owns is named and not run |
| `tier`             | The services tier of the `node:test` runner                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Every declared step runs. Each row of `steps.tsv`, and each step of the state file, holds the step's exit code and its seconds; the verdict (`scripts/testing/battery-verdict.mjs`) holds the rows to the declared steps by name, and is red on a missing one, on one it does not know and on a row of any other form. It is red too on a lost worker or an unhandled error in the log of any step that runs Vitest, whatever its exit code.

**What one run of each suite does not see.** A test that fails now and then is caught by running it often. The tests a change writes are, by `repeat`. A test the change does not touch has, before publication, one run in the battery and the ones CI gives it on each push, all in the same order: until the battery ran each suite once it had two in the battery. The night has six runs, three of the API's unit suite and three of the gate suites, in random order (the job `unit-randomized` of `nightly.yml`), and one failure among them opens the nightly's issue or comments on it. So an unsteady test the change did not touch can reach `main` and is found the next night, not before. The suites of the packages, the workers and the portals are not in the random runs: they had one run in the battery before and have one now, and one more in the nightly's full suite. No test may name `retry`, which would hide one everywhere: lint refuses it on every test file and Vitest configuration.

### The full vitest run, locally

`turbo run test --force --concurrency=2 --summarize` on 2026-09-27 (R): turbo scheduled 169 tasks (86 `test`, 83 `build` they depend on), 169 successful, 0 cached, wall clock 535,077 ms. All 86 `test` tasks printed a vitest summary. The sum of vitest `Duration` over the 86 packages is 572.2 s. `@apps/api` holds 577 of the 832 files (69.4%), 8,988 of the 12,623 tests (71.2%) and 449.0 s of the 572.2 s (78.5%).

| Package                       | Test files | Tests | vitest Duration (s) |
| ----------------------------- | ---------- | ----- | ------------------- |
| `@apps/api`                   | 577        | 8,988 | 449.0               |
| `@providers/tiktok`           | 12         | 624   | 5.7                 |
| `@apps/client`                | 43         | 541   | 22.9                |
| `@adapters/cache-redis`       | 9          | 175   | 1.2                 |
| `@providers/instagram`        | 9          | 125   | 2.8                 |
| `@apps/workers`               | 17         | 125   | 2.2                 |
| `@providers/snapchat`         | 5          | 120   | 1.8                 |
| `@apps/admin`                 | 15         | 114   | 7.3                 |
| `@providers/linkedin`         | 6          | 108   | 1.2                 |
| `@adapters/dead-letter-queue` | 4          | 94    | 1.6                 |

`@providers/tiktok` left the tree after this run (#1131); the full table marks every package that did.

<details>
<summary>All 86 packages</summary>

| Package                               | Test files | Tests | vitest Duration (s) | Notes                   |
| ------------------------------------- | ---------- | ----- | ------------------- | ----------------------- |
| `@apps/api`                           | 577        | 8,988 | 449.0               |                         |
| `@providers/tiktok`                   | 12         | 624   | 5.7                 | left the tree, #1131    |
| `@apps/client`                        | 43         | 541   | 22.9                |                         |
| `@adapters/cache-redis`               | 9          | 175   | 1.2                 |                         |
| `@providers/instagram`                | 9          | 125   | 2.8                 |                         |
| `@apps/workers`                       | 17         | 125   | 2.2                 |                         |
| `@providers/snapchat`                 | 5          | 120   | 1.8                 | 1 file skipped, 9 todo  |
| `@apps/admin`                         | 15         | 114   | 7.3                 |                         |
| `@providers/linkedin`                 | 6          | 108   | 1.2                 | 1 file skipped, 12 todo |
| `@adapters/dead-letter-queue`         | 4          | 94    | 1.6                 |                         |
| `@providers/telegram`                 | 5          | 84    | 1.8                 | 1 file skipped, 11 todo |
| `@providers/youtube`                  | 4          | 84    | 1.7                 |                         |
| `@providers/bluesky`                  | 3          | 81    | 1.1                 |                         |
| `@adapters/external-apis`             | 5          | 79    | 1.6                 |                         |
| `@adapters/db-prisma`                 | 4          | 70    | 1.5                 |                         |
| `@providers/x`                        | 7          | 70    | 7.8                 |                         |
| `@adapters/queue-bullmq`              | 5          | 68    | 1.6                 |                         |
| `@providers/facebook`                 | 5          | 67    | 2.2                 |                         |
| `@core/bulk-scheduling`               | 4          | 60    | 1.1                 |                         |
| `@providers/pinterest`                | 4          | 60    | 1.0                 | 1 file skipped, 11 todo |
| `@core/projects`                      | 3          | 58    | 1.4                 |                         |
| `@core/domain`                        | 4          | 55    | 1.0                 |                         |
| `@providers/shared`                   | 2          | 49    | 1.0                 |                         |
| `@adapters/storage-s3`                | 2          | 47    | 1.3                 |                         |
| `@core/accounts`                      | 3          | 43    | 1.9                 |                         |
| `@observability/background-scheduler` | 2          | 39    | 0.3                 |                         |
| `@adapters/storage-cloudinary`        | 1          | 39    | 1.1                 | left the tree, #1061    |
| `@adapters/fallback-strategies`       | 2          | 36    | 1.6                 |                         |
| `@core/customer-auth`                 | 3          | 35    | 0.9                 |                         |
| `@observability/browser-logger`       | 3          | 34    | 0.7                 |                         |
| `@core/application`                   | 2          | 31    | 0.9                 |                         |
| `@core/posts`                         | 2          | 27    | 1.2                 |                         |
| `@providers/threads`                  | 1          | 23    | 1.3                 |                         |
| `@packages/api-errors`                | 1          | 20    | 0.1                 |                         |
| `@core/team`                          | 3          | 19    | 1.1                 |                         |
| `@core/threading`                     | 1          | 18    | 0.9                 |                         |
| `@core/engine`                        | 1          | 17    | 0.8                 | left the tree, #1121    |
| `@core/security`                      | 2          | 15    | 0.9                 |                         |
| `@monitoring/circuit-breaker`         | 1          | 14    | 0.8                 | left the tree, #1130    |
| `@core/billing`                       | 2          | 14    | 0.8                 |                         |
| `@core/recurring`                     | 2          | 13    | 0.9                 |                         |
| `@adapters/crm-hubspot`               | 1          | 13    | 0.1                 | left the tree, #1061    |
| `@adapters/crm-salesforce`            | 1          | 12    | 0.1                 | left the tree, #1061    |
| `@packages/api-common`                | 1          | 10    | 0.1                 |                         |
| `@core/campaigns`                     | 2          | 10    | 0.9                 |                         |
| `@core/apiKeys`                       | 1          | 10    | 0.8                 | left the tree, #1125    |
| `@core/auth`                          | 1          | 8     | 0.8                 |                         |
| `@core/external-notifications`        | 1          | 8     | 0.8                 |                         |
| `@core/ai-image`                      | 1          | 7     | 0.8                 |                         |
| `@packages/query-client`              | 1          | 6     | 0.8                 |                         |
| `@packages/i18n`                      | 1          | 6     | 0.1                 |                         |
| `@core/reports`                       | 1          | 6     | 0.9                 |                         |
| `@core/links`                         | 1          | 6     | 1.2                 |                         |
| `@core/brand-voice`                   | 1          | 5     | 0.8                 |                         |
| `@core/settings`                      | 1          | 5     | 0.8                 |                         |
| `@core/brand-kit`                     | 1          | 5     | 0.8                 |                         |
| `@core/analytics`                     | 1          | 5     | 0.8                 |                         |
| `@core/crm`                           | 1          | 5     | 0.8                 | left the tree, #1122    |
| `@core/compliance`                    | 1          | 5     | 0.8                 |                         |
| `@core/embeddings`                    | 1          | 5     | 0.8                 |                         |
| `@observability/logger`               | 1          | 4     | 0.1                 |                         |
| `@core/inbox`                         | 1          | 4     | 0.8                 |                         |
| `@core/webhooks`                      | 1          | 4     | 0.8                 | left the tree           |
| `@core/utm`                           | 1          | 4     | 1.1                 |                         |
| `@core/channels`                      | 1          | 4     | 1.1                 |                         |
| `@core/trends`                        | 1          | 4     | 0.8                 |                         |
| `@core/crisis`                        | 1          | 4     | 1.2                 |                         |
| `@core/first-comment`                 | 1          | 4     | 0.9                 |                         |
| `@core/notifications`                 | 1          | 4     | 0.8                 |                         |
| `@core/usage`                         | 1          | 4     | 0.8                 |                         |
| `@core/listening`                     | 1          | 4     | 0.8                 |                         |
| `@core/integrations`                  | 1          | 4     | 0.8                 |                         |
| `@core/aiPromptTemplates`             | 1          | 4     | 0.8                 |                         |
| `@core/comments`                      | 1          | 4     | 0.8                 |                         |
| `@core/guardrails`                    | 1          | 4     | 0.1                 |                         |
| `@core/providers`                     | 1          | 4     | 0.9                 |                         |
| `@core/custom-reports`                | 1          | 4     | 0.8                 |                         |
| `@core/approvals`                     | 1          | 4     | 0.9                 |                         |
| `@core/referral`                      | 1          | 4     | 0.8                 |                         |
| `@core/assets`                        | 1          | 4     | 0.8                 |                         |
| `@core/ml`                            | 1          | 4     | 0.8                 |                         |
| `@core/mentions`                      | 1          | 4     | 0.8                 |                         |
| `@core/style-guide`                   | 1          | 4     | 0.8                 |                         |
| `@core/glossary`                      | 1          | 4     | 0.8                 |                         |
| `@core/ai`                            | 1          | 4     | 0.8                 |                         |
| `@core/tasks`                         | 1          | 3     | 0.8                 |                         |

</details>

`ci.yml` excludes `@apps/client` from `Package Tests` with the comment that its `test` script (`vitest`, no `run`) is watch mode and would hang the job. In this local turbo run that same script completed: 43 files, 541 tests, 22.9 s (R). Its behaviour on a CI runner was not measured.

### First executions of what had never run

#### The 20 `node:test` suites no runner reaches

These are the files fitness #30 counts (baseline lowered from 21 to 20 on 2026-09-27, PR #314). Each file ran in its own process so a broken `before` hook could not hide a neighbour's verdict (R, `dark/SUMMARY.txt`):

- **18 of 20 pass as they are**, 71 tests, none skipped. They include the four customer MFA suites (`mfaCustomer` 8, `mfaTotpSingleUse` 4, `customerLoginMfa` 3, `customerLoginMfaE2e` 3), `redisTokenBucketRateLimiter` 4 and `data-retention` 2.
- **`tests/integration/trendRadarRoutes.test.ts` — 5 of 5 cancelled.** The suite's `before` hook fails at line 100: `prisma.trendRadarResult.create()` omits the required `dayKey` ("Argument `dayKey` is missing"), so node cancels every test in the file.
- **`tests/universal-client-dashboard.integration.test.ts` — deleted by WU-2.6a on 2026-10-29 (`PR d26a`); in the dark-suite run it was 9 tests: 3 pass, 5 fail, 1 skip.** The first failure was line 96: it expected 9 registered providers and the registry reported 11. The others: line 130 (active-provider count), line 171 (health monitoring expected 200), lines 256 and 272 (expected 404 and 400, received 401). In the same run the file printed its own summary, "All integration tests passed! Universal Client Dashboard is fully functional."

The August audit listed `mfaBackupCodeSingleUse.integration.test.ts` among these orphans; `run-tests.sh:313-314` now names it in batch `integration:mfa-backup-single-use`, which ran 4 tests in CI run 36281151728 (M; R, `ci-outbox.log`).

#### `security/tests`

Seven files outside every pnpm workspace, resolved from the root manifest, same one-file-per-process method (R). The runner script counted a file whose every test skipped as OK; here such a file is **vacuous**.

| File                                               | Tests | Pass | Fail | Skip | Verdict |
| -------------------------------------------------- | ----- | ---- | ---- | ---- | ------- |
| `api-security.injection.test.ts`                   | 10    | 0    | 0    | 10   | vacuous |
| `api-security.validation-auth.test.ts`             | 10    | 0    | 0    | 10   | vacuous |
| `infrastructure-security.test.ts`                  | 16    | 0    | 0    | 16   | vacuous |
| `injection-tests.ldap-xml-template-header.test.ts` | 8     | 0    | 0    | 8    | vacuous |
| `injection-tests.sql-nosql.test.ts`                | 6     | 0    | 0    | 6    | vacuous |
| `injection-tests.xss-command.test.ts`              | 6     | 0    | 0    | 6    | vacuous |
| `auth-security.test.ts`                            | 9     | 3    | 6    | 0    | red     |

The six vacuous suites register a user through `POST /api/auth/register` (directly or via `injection-tests.test-helpers.ts`); the TAP records "Route POST:/api/auth/register not found", no token is obtained, `dbAvailable` becomes false, and every test skips with the message "Database not available" or "Database or auth not available" — while Postgres and Redis were up. `auth-security.test.ts` targets `POST /auth/register`, which does not exist either. Its first failure is `Weak password "123456" should be rejected (got 404)`; of its six failures, four receive 404 and two (the SQL and NoSQL injection-in-login cases) receive 429. The disposition of this suite is SMELL-83, owned by [N-TEST-1 in the plan](../product/PLAN.md).

#### E2E, `apps/client`

`pnpm --filter @apps/client test:e2e` (R, 1.8 minutes, exit 1): **834 tests, 3 passed, 795 failed, 36 skipped.** The 834 are 6 browser projects × 139 tests; the three specialised projects contributed none.

- **The 3 passes are the first green E2E in this repository's history**: `a11y.spec.ts`, "login page has no critical/serious WCAG 2 AA violations", in the `chromium`, `mobile-chrome` and `tablet` projects.
- **In the three Chromium-based projects, every failure is the same defect**: 132 per project, all `ReferenceError` — `AnalyticsPage` (42), `AuthPage` (27 in `auth.spec.ts`, 25 in `visual.spec.ts`), `PublishingPage` (38). Four of the five specs import only `{ test, expect } from "../config/test-setup"` (for example `apps/client/tests/e2e/tests/auth.spec.ts:6`) and then construct page objects they never import (`auth.spec.ts:20`: `new AuthPage(page)`); the page objects exist under `apps/client/tests/e2e/pages/`.
- **`firefox`, `webkit` and `mobile-safari` failed 133 each on `browserType.launch: Executable doesn't exist`**: only Chromium was installed on the measuring host (`pw-install.log`). That is an environment fact, not a repository fact.
- The 36 skips are the 6 committed `test.skip(` calls × 6 projects. The global setup logged "Cannot navigate to invalid URL" for `/login` and "Failed to seed test data" and continued.
- `apps/client/tests/e2e/config/playwright.config.ts` defines `webServer` only when `CI !== "true"` (`webServer: !isCI ? {…} : undefined`, with `reuseExistingServer: !isCI`), so under `CI=true` nothing starts the portal.

#### E2E, `apps/admin`

The admin config run by hand, because `apps/admin/package.json` has no E2E script (R, 7.5 minutes, one worker, one `chromium` project): **37 tests in 4 spec files, 8 passed, 29 failed.**

- The seed helper failed 21 times. `apps/admin/tests/e2e/helpers.ts:38` runs `pnpm --filter @infra/prisma exec -- node -e "const { prisma } = require('./src/client.ts'); …"` under bare `node`, with no TypeScript loader; `infra/prisma/src/client.ts:10` imports `../generated/prisma/client/client.js`, and the generated directory holds 133 `.ts` files and no `.js` (M), so the helper dies with `ERR_MODULE_NOT_FOUND`. The same command with the loader yields `typeof prisma === "object"` (F).
- One failure is a real accessibility defect, unrelated to seeding: `/en/login` has a **serious `color-contrast` violation** — the submit button renders `#ffffff` on `#3b82f6`, contrast 3.67 against the 4.5:1 WCAG AA minimum.
- The 8 passes need no seeded user: six login-page rendering and loading-state tests, "Content page renders without errors" and "Posts: no JavaScript errors on load".

#### `perf:db` and k6

`perf:db` is `tsx performance/database/postgres-stress.test.ts` in the root `package.json`. Five root `perf:*` scripts use the same bare-`tsx <file>` form, and fitness #27 Part A scopes neither the root `package.json` nor that form (F). The failure has three layers:

1. **Module resolution.** CI's `db-stress` job failed 38 of 38 times with `Cannot find module '@adapters/db-prisma/dist/index.js'`: nothing builds before the run (P).
2. **A stale call.** `postgres-stress.test.ts:44` calls `createBullMQQueueAdapter()` with no argument. Run with the development condition and the database env, it dies with `TypeError: Cannot read properties of undefined (reading 'connection')` at `packages/adapters/queue-bullmq/src/queue-adapter.ts:73` (R). The factory has required an `options` argument since `231a8798` (2026-04-30), and `aca3638d` (2026-06-09) made the injected connection mandatory; the stress file was last changed on 2026-06-08 (`47556bbf`) (M, `git log -S` and `git log -1`).
3. **Every failure exits 0.** `postgres-stress.test.ts:621` is `runPostgresStressTest().catch(console.error);`. All three local invocations printed a stack trace and exited 0 (R). Layer 1 fails while the module loads, before that `catch` is attached, and that is why CI turned red at all; with layer 1 alone repaired, the job would report green over a stress test that ran nothing.

`k6 Load Test` has `needs: db-stress`, so **its 6 scenarios have never run** (P). The k6 image is `grafana/k6:latest`, unpinned (`performance.yml:208`).

#### Nightly

31 issues labelled `nightly-failure` are open, created from 2026-08-26 to 2026-09-26 (M, `gh issue list --label nightly-failure --state open`). The plan counted 40 failures in 40 runs, with the test steps passing inside them (P). The latest run, 36229399515 on 2026-09-26, failed on the step "Upload mutation reports" (M, `gh run view`), a step that no longer exists on `main`. No nightly had run on a tree without that step when this document was written (2026-09-27T02:03Z).

### The `node:test` runner

Carried over on 2026-10-17 from the testing strategy page, and read against `apps/api/scripts/run-tests.sh`, `scripts/testing/node-summary-reporter.mjs`, the `Integration Tests` job of `ci.yml` and `packages/eslint-plugin-testing` (M).

**The collector.** `apps/api/scripts/run-tests.sh` finds the suites by suffix: the services tier is every `*.integration.test.ts` under `tests/`, the live tier every `*.live.test.ts`. It runs each file in its own Node.js process, one after another, so every file gets its own verdict, and before each live file it probes the API at `TEST_API_URL` and the workers at `TEST_WORKERS_READY_URL`. `--test-force-exit` ends a process that Prisma's connection pool would keep open.

**The verdict comes from Node's test events, not from a formatted report.** Node declares the text of its reporters unstable and ships no JSON reporter, so each process runs the repository's own reporter, `scripts/testing/node-summary-reporter.mjs` (design decision DD-7). It reads the documented `TestsStream` events and prints one anchored line, which is all the collector reads:

```text
@@SUMMARY tests=N pass=N fail=N cancelled=N skipped=N todo=N
```

| What a file's run shows                   | What the reporter does                                                                                                                                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The counts                                | Takes them from the run's `test:summary` event and cross-checks them against its own tally of the test events; on a mismatch it prints both and the line takes the count that fails the run |
| A test cut short (a broken `before` hook) | Counts it as cancelled, as Node does: a failure of type `cancelledByParent`, `testTimeoutFailure` or `testAborted`                                                                          |
| A file that registers no test             | Leaves out the passing test Node reports in its place, named by the file's path, so the file counts zero tests, which fails a run with `TIER` set                                           |
| A failure                                 | Prints `failed:`, `cancelled:` or `suite failed:` with the test's name and location, its error, its cause and its first stack frames outside Node                                           |
| A skip or a todo                          | Prints `skipped:` or `todo:` with its reason                                                                                                                                                |
| What a suite prints, and each diagnostic  | Relays it behind `# `, so no line a suite prints can pass for the summary line                                                                                                              |

A file fails on any failed or cancelled test, on a skipped test or zero tests when `TIER` is set, on a non-zero exit, and on a run with no `@@SUMMARY` line at all.

**Tiers, and the order CI runs them in.** `TIER` picks what one run executes: unset runs both tiers (the local default, without the tier-only skip and zero-collection guards), `pr-integration` runs the services tier alone and `live-integration` the live tier alone. The `Integration Tests` job of `ci.yml` runs `pr-integration` before it starts the API and the workers, and `live-integration` after them. The order matters: a running API advances every tenant's sagas from its own retry scan, so a services suite that shares the database with one races a saga engine it never booted (DEF-82). The battery's `tier` step runs `pr-integration` with no API running.

**Order.** Each tier runs in byte order, and `TEST_ORDER=reverse` reverses it. `TEST_ORDER=random` orders it by the sha256 of `<TEST_SEED>\n<path>`, so the order depends only on the seed, and the run prints `TEST_ORDER=random TEST_SEED=<n>` once, before its first file. `TEST_SEED` is an integer from 0 to 4294967295 with no leading zeros, the range of Node's `--test-random-seed`; it is drawn when unset, and setting it without `TEST_ORDER=random` exits 2. Pass the same seed to Node through `EXTRA_FLAGS` to shuffle the tests inside each file too.

```bash
# From apps/api. Unit and eval suites (vitest):
pnpm test
# Both node:test tiers. Needs PostgreSQL and Redis and the root .env.test exported;
# the live tier also needs the API and the workers running, with TEST_API_URL and
# TEST_WORKERS_READY_URL exported (http://localhost:3000 and
# http://localhost:3300/health/ready for a local stack).
pnpm test:integration
# The two halves CI runs apart
TIER=pr-integration bash scripts/run-tests.sh
TIER=live-integration bash scripts/run-tests.sh
# The services tier in a seeded order, the tests inside each file shuffled by the same seed
TIER=pr-integration TEST_ORDER=random TEST_SEED=7 \
  EXTRA_FLAGS="--test-randomize --test-random-seed=7" bash scripts/run-tests.sh
# Only the named suites, each in its own tier and with its tier's guards
bash scripts/run-tests.sh tests/auth.integration.test.ts tests/security.live.test.ts
# What the collector runs for one file; SUMMARY_REPORTER is the absolute path of
# scripts/testing/node-summary-reporter.mjs
node --conditions development --import tsx --test \
  --test-reporter="$SUMMARY_REPORTER" --test-reporter-destination=stdout \
  --test-force-exit --test-concurrency=1 --test-timeout="${TIMEOUT:-30000}" "$file"
```

**Diagnostic output goes to stderr.** In a node:test child process, stdout is the runner's message channel: the parent reads it as serialized frames, and on Node 24.15.0 a line written right after a frame whose third byte is 0x80 or above (a leading "✓", "⚠️" or emoji) is read as the next frame's length, so the whole file is reported failed although its tests passed (DEF-83). Write diagnostics with `console.error` or `console.warn`, and nothing to stdout: the byte that decides is the third of the text at run time, so an ASCII-leading line such as "OK✓" fails too, and no reading of the source can tell a safe line from a fatal one. The lint rule `testing/no-stdout-in-node-test` (`packages/eslint-plugin-testing`) holds this on every file under `apps/api/tests` outside `unit/` and `eval/`: it rejects a call of `process.stdout.write` and of each console member that writes to stdout (`log`, `info`, `debug`, `dir`, `dirxml`, `table`, `count`, `group`, `groupCollapsed`, `timeLog`, `timeEnd`), through an alias too, and leaves a spy or a mock alone. Three dead files no suite imported (`tests/run.ts`, `tests/run-with-coverage.ts`, `tests/setup/verifyServices.ts`) were ignored until WU-2.7 deleted them on 2026-10-29 (`PR d27`); no file under the glob is ignored since. A module outside that glob that a node:test suite imports runs in the child as well, and the rule does not see it: `tests/unit/admin/adminTestHelper.ts`, `tests/unit/sagaManager.test-helpers.ts`, `apps/workers/tests/setup.ts` and `infra/prisma/scripts/backfill-admin-mfa-backup-codes.ts` are imported that way, and none of them writes to stdout. Node fixed the parser in v24.20.0 ([nodejs/node#64706](https://github.com/nodejs/node/pull/64706)) and more fully in v26.11.1 ([nodejs/node#66273](https://github.com/nodejs/node/pull/66273)). The repository has run on Node 26.11.1 or later since 2026-10-15 (ADR-0038), and the rule stays.

## 4. Gates that cannot fail

These are not coverage gaps. Each is a check whose construction prevents it from turning red, or from saying why it did.

1. **`Test and Build` runs no tests on a pull request.** The step carries `if: github.event_name == 'push'` (`production-ci.yml:197-198`), the check is required, and on push it tests only packages changed against `HEAD^1`.
2. **`Coverage Merge` cannot fail when a shard fails.** `needs: test` covers the whole matrix (`ci.yml:250`), so when a shard is red the only job that enforces the coverage floors does not run — and it is also the only job that would render the blob into a readable failure (P). Whether a skipped required check satisfies branch protection is under "Not measured".
3. **The blind shard.** `--reporter=blob` replaces the default reporter and `apps/api` declares no other, so a red shard prints no test name, file, count or error class; a search of the failing log for 10 distinct markers returns nothing (P). `Integration Tests` is the opposite model: it names the failing batch and prints every `not ok` with its TAP block (R, `ci-outbox.log`).
4. **The OpenAPI drift gate skips silently.** Both steps carry `if: matrix.shard == 1` (`ci.yml:211`, `:227`), which GitHub wraps in an implicit `success()`, so any earlier failure in shard 1 skips the drift check; the plan saw that in 4 of the last 6 red runs (P).
5. **`Security Audit` is emitted by two jobs** (`ci.yml:675` and `production-ci.yml:24`) and satisfies one required context.

Two related defects surfaced while executing:

- **The shard-1 flake, unprovable by construction.** `Test Suite (shard 1)` reported FAILURE and SUCCESS on the same SHA, `12e1212d`, at 23:12 and 23:28 (P). The failing attempt's blob, merged in isolation, shows every visible file passing, one `{ type: 'Unhandled Error', stacks: [] }`, and a summary of "Test Files no tests / Tests no tests / Errors 1 error" (R, `flake-blob/`): the artifact cannot say which test failed. On `034efa99`, `Test and Build` showed the other face: `[vitest-pool]: Worker forks emitted error`, 576 of 577 files passing, zero assertion failures (P).
- **The outbox smoke races the API's own relay.** `apps/api/tests/integration/bulkScheduleOutboxSmoke.test.ts:139-143` builds its own relay, calls `relay.poll()` once and asserts exactly one enqueued job, while the API process that `Integration Tests` boots starts the real relay at `apps/api/src/index.ts:798` (`outboxRelay.start()`, inside `start()`, with no environment condition). Both compete for the same rows through the claim at `apps/api/src/infrastructure/outbox/OutboxClaimService.ts:90-98` (`publishedAt IS NULL AND retryCount < maxRetries AND nextRetryAt <= now AND (claimedAt IS NULL OR claimedAt < leaseExpiry)`). The neighbouring `apps/api/tests/integration/outbox/OutboxRelay.integration.test.ts` documents exactly this competition at lines 13-20 and defends against it with a sentinel pre-claim and `TEST_LEASE_MS = 30_000` (line 52); the smoke has no such defence. CI run 36281151728 on `6701be00` failed it with "one job enqueued per confirmed row", expected 1, actual 0, at line 143 (933 of 934 passing, R); a re-run of the same SHA passed 934 of 934 (F). A flake, not a regression of the merged chain.

## 5. Chaos scenarios

Read from the tree on 2026-10-17 (M). The page this section replaces, [`docs/architecture/chaos-testing.md`](https://github.com/edwardricardo/omni-post/blob/785fe200804209ae8d8453f2667194671fce8f4f/docs/architecture/chaos-testing.md), planned three levels of chaos testing; only the first exists.

**What exists: simulated failures over in-memory doubles.** `apps/api/tests/chaos/chaos-helpers.ts` exports three helpers:

- `createChaosHarness()` builds the real `SagaManagerImpl` over in-memory doubles of Prisma, Redis and the event service, with a `NoopBackgroundTaskScheduler`. The scheduler never fires by itself; a test calls `scheduler.triggerTask("saga-retry-recovery")` to run the recovery checker at the moment it chooses, so no scenario waits on a wall clock.
- `TransientFailingStep` is a saga step that returns the `failed` outcome a set number of times and then succeeds; its `attempts` count is readable from the test.
- `waitForSagaStatus(manager, sagaId, target, options)` polls the manager until the saga reaches the target status or the timeout expires.

Two scenarios use them, both `node:test` files: `saga-step-retry-recovery.integration.test.ts` (a step that fails twice reaches `COMPLETED` through the recovery checker) and `sagaWaitAmplification.integration.test.ts` (a four-channel publish whose channels all succeed reaches `COMPLETED` with no retry spent on a sibling's completion event, and one whose channel genuinely errors still spends the retry budget per failure and ends `FAILED` with the real cause). Neither touches a database or Redis, but the `*.integration.test.ts` suffix puts both in the services tier: `bash scripts/run-tests.sh --list` from `apps/api` lists them as `integration`. What separates them from a unit test is the flow they exercise, the whole retry and recovery lifecycle of the engine, not the doubles they use.

**Where they run.** In the required `Integration Tests` check, with every other services-tier suite, and nightly in `.github/workflows/chaos.yml` (03:30 UTC and on dispatch), which runs `pnpm --filter @apps/api run test:integration` with `TIER=pr-integration` against Postgres and Redis service containers and opens an issue labelled `chaos-failure`, `P1`, `reliability` when the step fails. Because that job runs the whole services tier, a red nightly can come from any integration suite, not only a chaos scenario; the failing test name in the log decides which. The runbook the issue points to is [chaos-saga-step-retry.md](../runbooks/chaos-saga-step-retry.md), which covers both scenarios and the `succeeded` / `failed` / `waiting` outcome contract they depend on.

**What does not exist.** No scenario kills a real process (`SIGKILL` or `SIGTERM`) and restarts it against a real database, and no production fault injection exists. The outbox-relay crash between claim and publish and the stalled BullMQ job, which the replaced page listed as the next scenarios, were never written: `apps/api/tests/chaos/` holds the helpers and the two files above and nothing else.

## 6. Provider contract tests

Read from the tree on 2026-10-17 (M). The page this section replaces, [`docs/architecture/provider-testing.md`](https://github.com/edwardricardo/omni-post/blob/30dc599d05aa7806762c182d63f27c6a24afa8ed/docs/architecture/provider-testing.md), described three layers per provider; the first is general, the second has one proof, the third does not exist.

| Layer                        | What it exercises                                             | State                                                                                                                                                                                                        |
| ---------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit, with `vi.fn()` doubles | The adapter's own logic: rendering, parameters, error mapping | Every one of the 11 provider packages has vitest suites. 9 of the 11 adapters accept an `apiClientFactory` that a test replaces with a double; `BlueskyAdapter` and `ThreadsAdapter` do not                  |
| Contract, with MSW           | Adapter and apiClient together against HTTP handlers          | One file: `packages/providers/telegram/tests/TelegramAdapter.publish.msw.test.ts`, 2 tests                                                                                                                   |
| Sandbox, real provider APIs  | Upstream API drift                                            | None. No `test:sandbox` script and no sandbox workflow exist; the one example, `packages/providers/_template/tests/integration/sandbox.template.test.ts`, was quarantined and left with WU-2.6a (2026-10-29) |

**How the contract layer works.** `@providers/shared/test-utils/msw-helpers` (source `packages/providers/shared/src/test-utils/msw-helpers.ts`, a subpath export of `@providers/shared` with a `development` condition) exports `createProviderMockServer(handlers)`, a wrapper over `setupServer` from `msw/node`, and re-exports `http` and `HttpResponse`. The Telegram file builds the adapter with no factory, so the real apiClient issues a real `fetch()`, and MSW answers it. Its hooks are the pattern to copy: `server.listen({ onUnhandledFrame: "error" })` in `beforeAll`, `server.resetHandlers()` in `afterEach`, `server.close()` in `afterAll`. `onUnhandledFrame: "error"` is what makes it a contract test: a request the handlers do not declare fails the test instead of passing silently. Such a test survives a refactor inside the apiClient and fails on a change to the URL, headers or response shape, which is the drift it exists to catch; logic that makes no HTTP call stays better tested with `vi.fn()` doubles.

**Wiring.** `msw` is a catalog dependency (3.0.13), declared by the root, `apps/api` and `apps/client`, and by `@providers/shared` as an optional peer, so a provider package that writes no MSW test does not need it. No provider `vitest.config.ts` needs an alias for the subpath: the shared factory resolves the `development` condition to source. `XAdapter` calls the X API through `twitter-api-v2` 1.31.0, so a contract test there would intercept that library's requests rather than a direct `fetch()`; none has been written.

## 7. End-to-end

Read from the tree on 2026-10-17 (M); the results of the first local runs are in section 3 under "E2E, `apps/client`" and "E2E, `apps/admin`". The four guides this section replaces were removed from the repository on 2026-10-17 (their last versions are linked at the top of this document). The client guide promised runs on every push and pull request and a cross-browser matrix; the admin guides, a reset endpoint, `/api/admin/auth/test/reset`, and admin `test:e2e` scripts. None of that holds.

**In CI: nothing.** No workflow runs `playwright test`. The `Storybook Stories` job of `ci.yml` installs Chromium for vitest browser mode and runs no spec. All 9 specs are entries of `packages/test-contracts/quarantine.json` (owner `WU-6.E8`, since 2026-10-14), and the `playwright` collector of `packages/test-contracts/collectors.json` names no job.

**Shared.** `@playwright/test` and `@axe-core/playwright` are catalog dependencies of both portals. Each portal has an `expectPageToBeAccessible` helper over `AxeBuilder` in `tests/e2e/utils/a11y.ts`, used by its `a11y.spec.ts`. Install the browser once with `pnpm --filter @apps/client exec playwright install --with-deps chromium`, the command CI uses for the stories job. Both suites expect PostgreSQL and Redis (`pnpm db:up`) and the API on `http://localhost:3000` (`pnpm dev:api`).

| Portal        | Config                                              | Specs                                                                                           | Scripts                                                                                                                                | Portal it targets                                                                                                     |
| ------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `apps/client` | `apps/client/tests/e2e/config/playwright.config.ts` | 5 under `apps/client/tests/e2e/tests/`: `a11y`, `analytics`, `auth`, `publishing`, `visual`     | `test:e2e` and its `:ui`, `:headed`, `:debug`, `:report`, `:auth`, `:publishing`, `:analytics`, `:mobile`, `:accessibility`, `:visual` | `BASE_URL`, default `http://localhost:3200`; started by the config's `webServer` (`pnpm dev`) unless `CI` is `"true"` |
| `apps/admin`  | `apps/admin/playwright.config.ts`                   | 4 under `apps/admin/tests/e2e/`: `a11y` (1 test), `auth` (21), `content-flow` (5), `smoke` (10) | None: run `pnpm --filter @apps/admin exec playwright test`                                                                             | `PLAYWRIGHT_BASE_URL`, default `http://localhost:3100`; start it with `pnpm --filter @apps/admin dev`                 |

**`apps/client`.** The config declares 9 projects: `chromium`, `firefox`, `webkit`, `mobile-chrome`, `mobile-safari`, `tablet`, and three whose `testMatch` matches no file (`accessibility`, `visual-regression`, `performance`; section 2, "Dead globs"). It writes its reports to `test-results/` (HTML under `test-results/html-report`, plus JSON and JUnit). Page objects live in `tests/e2e/pages/` (`BasePage`, `AuthPage`, `DashboardPage`, `PublishingPage`, `AnalyticsPage`); custom fixtures in `tests/e2e/config/test-setup.ts`: `authenticatedPage` and `adminPage` (from the storage states in `tests/e2e/fixtures/`), `axeBuilder`, `testData` and `apiHelper`. Four specs construct page objects they do not import (section 3). The page objects select elements by `data-testid`, 207 distinct values, and no component renders one of them: the only `data-testid` attributes in the `.tsx` files of `apps/client/app`, `apps/client/components` and `packages/ui/src` are two in the test doubles of `TeamMemberRow.test.tsx` (M, `rg`). The global setup and teardown call `/api/test/seed`, `/api/test/cleanup` and `/api/test/files/cleanup` on the API; no route under `apps/api/src` registers any of them (M, `rg` over `apps/api/src`).

**`apps/admin`.** One `chromium` project, one worker and sequential files, because every test shares the test admin `test-admin@omnipost.local`; 60-second test timeout; 2 retries when `CI` is set; screenshot on failure, video retained on failure, trace on first retry; HTML report in `playwright-report/`. The page object is `tests/e2e/fixtures/LoginPage.ts`; it selects the login form by its `name` and `type` attributes and the error banner by `data-testid="login-error"`, all of which `apps/admin/components/auth/login-form.tsx` renders. `resetTestAdmin()` in `tests/e2e/helpers.ts` resets that account through Prisma because the API has no reset endpoint, and it fails as section 3 records: it runs the Prisma client under bare `node` without a TypeScript loader. Nothing in the repository creates that account: outside `apps/admin/tests` no seed or script names it, and `resetTestAdmin()`, which `auth.spec.ts` calls before each test, only updates it (`prisma.adminUser.updateMany`), so on a fresh database the specs that log in have no admin to log in as (M, `rg`).

## Findings for decision

Each entry states the evidence and the options seen. Choosing among them is the separate action plan; nothing here is a decision.

**F-1 — `Test and Build` promises tests and runs none on a PR.** Evidence: gate 1 above. Options seen: run the test step on PRs as well; rename the check to what it does; remove it from the required list and let `ci.yml` own PR validation, as the job's own comment says it does.

**F-2 — `Coverage Merge` is skipped exactly when a shard fails.** Evidence: gate 2. Options seen: run it with a status function (`!cancelled()`) and fail explicitly on a failed shard; move floor enforcement elsewhere; leave it and first establish whether a skipped required check blocks a merge.

**F-3 — The blob-only shard is blind, and the flake it hosts cannot be diagnosed.** Evidence: gate 3 and the shard-1 flake. Options seen: add a human-readable reporter next to `blob`; add an on-failure step that merges and prints the blob; collect more failing samples before changing the fork pool.

**F-4 — The OpenAPI drift gate disappears after any earlier shard-1 failure.** Evidence: gate 4. Options seen: give it a status function; move it to its own job.

**F-5 — One required context, two jobs.** Evidence: gate 5. Options seen: rename one job; keep both and record which one the context is meant to name.

**F-6 — The outbox smoke races the live relay.** Evidence: the outbox entry in "Gates that cannot fail". Options seen: adopt the sentinel pre-claim of `OutboxRelay.integration.test.ts`; keep the API's relay from starting under test; move the smoke to a batch with no API process; assert through the real relay instead of a second one.

**F-7 — `perf:db` cannot fail meaningfully, and k6 has never run.** Evidence: the three layers under "perf:db and k6". Options seen: build or add the development condition before the run; pass an injected connection or drop the queue from the stress test; exit non-zero on failure; retire the stress file; stop gating k6 on `db-stress`; pin the k6 image.

**F-8 — E2E exists and has no CI job; most specs cannot run at all.** Evidence: the client and admin E2E results. Options seen: import the page objects in the four client specs; fix or delete the three zero-match projects and the two scripts that select them; give `apps/admin` an E2E script and run its seed helper with a TypeScript loader; add a CI job with browsers and booted services; fix the admin login contrast; decide whether `CI=true` should start a web server.

**F-9 — 20 written `node:test` suites are unreached, and 18 of them already pass.** Evidence: the dark-suite results. Options seen: add the 18 to `run-tests.sh` batches (fitness #30's baseline then falls with them); repair the `trendRadarRoutes` fixture's missing `dayKey`; rewrite or delete `universal-client-dashboard.integration.test.ts`, whose assertions expect 9 providers where the registry has 11 and whose own summary prints success on failure (renamed `.live.test.ts` on 2026-10-09 and deleted by WU-2.6a on 2026-10-29).

**F-10 — `security/tests` is vacuous or red, and its skip messages blame a database that was up.** Evidence: the `security/tests` table. Options seen: point the suites at routes that exist and wire them into a runner with a skip counter-gate; fold the useful cases into the `apps/api` integration tier; delete the suite (SMELL-83).

**F-11 — Coverage is measured for one package.** Evidence: 1 of 86 configs, 551 of 1,896 files. Options seen: add coverage to the shared factory with measured per-package floors, starting with `packages/core`; measure per package without floors first; amend the canon's per-layer targets to what is measured.

**F-12 — Eleven packages produce no test signal, including `packages/ui`.** Evidence: "Packages with no test config". Options seen: require every workspace to declare `test` or appear in a justified allowlist; write suites for `ui`, `health-checks` and `opentelemetry`; retire the three storage adapters if nothing imports them.

**F-13 — Toolchain drift.** Evidence: the Jest 30 stack in the tree against the canon's "Jest is NOT allowed"; two vitest generations; `@types/node` one major ahead of the runtime and no `engines` field anywhere; 24 configs re-declaring the factory's defaults and `apps/workers` carrying its own copy of the factory's helper; 86 dead shims; MSW wired by no config while 9 client integration files stub `fetch`; the dependency lag. Options seen: per item, either align it or record the reason next to it, as the Storybook, `esbuild` and `eslint` holds already are.

**F-14 — Thirty-one unread nightly alarms.** Evidence: the nightly section. Options seen: close the issues filed for a step that no longer exists after the first green nightly; change how failures are reported so repeats do not open a new issue each night.

**F-15 — `test:coverage` is cacheable in turbo.** Evidence: `turbo.json` declares `test:coverage` with `outputs: ["coverage/**"]` and no `cache: false`, unlike `test` and `test:e2e` (M). Options seen: set `cache: false`; leave it while no workflow invokes the task.

**F-16 — `@apps/client`'s `test` script is `vitest` without `run`.** Evidence: the `Package Tests` exclusion comment against the local run completing. Options seen: make the script `vitest run` and drop the special case; keep the exclusion.

**F-17 — Mutation testing has no replacement.** Evidence: the tooling table. The options are in commit `d5b64af9`, which the plan entry N-CI-4 names.

## Not measured

- Whether a required check in state SKIPPED satisfies branch protection: no pull request in the corpus had `Coverage Merge` skipped with every other check green.
- Current coverage percentages: the floors were read from `apps/api/vitest.config.ts`, and the 2026-09-27 run did not enable coverage.
- The cause of the shard-1 failure on `12e1212d`, and whether the `Worker forks emitted error` crash belongs to the memory-exhaustion class that `maxWorkers: 1` bounds.
- Whether `@apps/client`'s `vitest` script hangs on a CI runner; it completed under turbo on the measuring host.
- Which of the 28 admin E2E failures other than the accessibility one are caused by the seed helper, test by test.
- The client E2E suite in Firefox and WebKit: those browsers were not installed on the measuring host.
- What Playwright does when `--project=accessibility`, `visual-regression` or `performance` is invoked alone with zero matching files.
- Whether all 78 `node:test` files named by `run-tests.sh` sit in a batch that `TIER=full-integration` selects.
- The five local integration failures seen while reproducing the red `main` were attributed to database contamination (85 migrations applied locally against 83 on disk: `20260917093257_add_post_channel_publication` and `20260919222448_add_retraction_alert_notifications` exist only in the local database, and `prisma migrate status` did not report them). Four are in `integration:tenant-isolation` and read the policy catalog; the fifth, an event-ordering assertion in `integration:saga-recovery` (`sagaPublishNowPromotion.test.ts`), was not traced to those migrations.
- Whether the stress logic in `postgres-stress.test.ts` works once its first two layers are repaired, and what the six k6 scenarios' thresholds would report.
- The dependency-lag counts were not re-run with `pnpm outdated -r`; only vitest was re-checked.
- The CI job timings were taken from the plan, not re-read from run logs.
- The plan's 45 single-file packages against the 50 counted here.
- Figures from the August audit that were not re-measured: the share of production modules outside every test's import closure, the frontend reach, the estimate of vacuous test blocks, and the state of the non-required check-runs (Container Security and others).

## How to extend

**Add tests to a package.** Give it a `vitest.config.ts` built with `defineWorkspaceVitestConfig` from `@packages/vitest-shared` without re-declaring the factory's defaults, and a `test` script that runs `vitest run`. A package without a `test` task is invisible to `turbo run test`, to `Package Tests` and to the nightly job; nothing reports its absence.

**Wire a `node:test` suite in `apps/api`.** Name it with the suffix of the tier that matches the services it needs, `*.integration.test.ts` for PostgreSQL and Redis or `*.live.test.ts` for a running API and its workers; `apps/api/scripts/run-tests.sh` collects it by that suffix. Fitness #30 (`pnpm --filter @packages/test-contracts reach --quarantine quarantine.json`, the `Test Contracts` check) fails on any test file that no collector a required check runs reaches, or that two collectors reach, unless the file is an entry of `packages/test-contracts/quarantine.json` with a reason, an owner and a `since` date. A change that brings a quarantined file into a tier, or deletes it, removes its entry in the same change: the check fails on an entry whose file is collected or gone.

**Add or change a gate.** Follow `docs/development/FITNESS_FUNCTIONS.md` "Extending the suite": prove the red path with a real non-zero exit before merging.

**Keep this document current.** Re-run the commands this document names, update **As of**, and move a finding out of "Findings for decision" only with the evidence that closes it. A number whose measurement could not be repeated goes to "Not measured"; it is not carried forward. The full vitest table re-derives from a `turbo run test --force --concurrency=2 --summarize` log: strip `\x1b\[[0-9;]*m`, then read each package's `Test Files`, `Tests` and `Duration` lines. This document carries an `**Owner:**` line and this section on keeping it current, and it is not one of the four canon documents fitness #24 holds.
