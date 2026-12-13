# ADR-0049: Every failure carries a registered code in the four applications: what a user reads, the log line and the report

- **Status**: Accepted
- **Date**: 2026-11-29
- **Decision-makers**: Product Owner (what the product does: the two destinations, a registered
  code for every failure, every application's reports, the three locks, and the design with its
  eight forks as recommended) and Maintainer (the guarded gates: forks 3, 4, 6 and 7)
  ([GOVERNANCE.md](../GOVERNANCE.md))
- **Consulted**: —
- **Informed**: —
- **Supersedes**: —
- **Superseded by**: —
- **Amends**: [ADR-0047](ADR-0047-central-error-system.md): decision 4.1 and fork 3 (the runtime's
  own `Error`), decision 8.6 (moves between files), decision 8.7 (who owns a context) and slice 2
  (the portals move before the routes they read); decision 12 names each point
- **Related**: [ADR-0013](ADR-0013-three-logger-factory-model.md) (the logger factories whose error
  hook reports); [ADR-0046](ADR-0046-feature-closes-with-no-open-item.md) (the plan-closure check,
  fitness #56, that lock 3 feeds)

## Context

1. **ADR-0047 decides what the server answers, and only that.** One registry of codes, one problem
   body, each portal's text by code and the rule `errors/no-inline-error`; its log line is the
   line of an answered failure (ADR-0047 decision 2.9). A failure that answers no request (a
   refusal when a process starts, a worker's or a background task's failure, a script's, a crash)
   reaches the log with no registered code, and the rule reads neither a plain raised error nor a
   refusal returned as a string. The six pull requests of F-01's closure that wrote product code
   added or rewrote 14 failure causes and added no code to the registry (measured on `b436b8b0b`).
2. **The Product Owner's request, 2026-11-29 (translated).** "We have to create a way to force
   every error to go to the error system; it is the only way the Maintainer will have to trace and
   resolve problems, and it will also be the only source of the messages to users, whether of
   Admin or of Client." Asked what goes where, the Product Owner named two destinations, what a
   user of a portal reads and the application's logs, and added: "every application must report
   its errors". The work comes after F-01 closes and before F-03 opens.
3. **What exists, measured on `main` at `457c1a03f`.** The rule's frozen list holds 3,485 sites in
   521 files and 128 contexts. A lexical audit of the shapes no rule reads counts 419 plain errors
   raised or rejected, 719 failures returned or typed as a string literal, 25 failure identifiers
   kept as constants outside the registry, 772 `error` or `warn` log lines with no code, and about
   230 texts a portal shows on a failure from outside its catalog; 77 call lines of the
   administration portal hand the user the backend's own sentence (`getErrorMessage` and
   `parseApiError(…).message`, `packages/api-errors/src/ApiError.ts`). Neither portal's catalogs
   hold the `errorCodes` namespace, and the workers report nothing.
4. **The reporting tool is decided.** The Maintainer decided on 2026-10-28 that each deployment
   reports to Sentry or GlitchTip, chosen by its DSN with the same SDK, and may add an OTLP backend
   (OTEL-IN-EVERY-APPLICATION, `docs/product/plan/cross-cutting.md:127`).
5. **The correlation id has a defect, read in the code.** The metrics `preHandler` sets
   `request.correlationId` to a fresh UUID (`apps/api/src/middleware/metricsMiddleware.ts:26` at commit `d954ade8b`), and
   the failure line prefers it to the request id (`apps/api/src/lib/errors/sendProblem.ts:151`),
   so a failure answered after `preHandler` logs a correlation id that is not its request id,
   against ADR-0047 decision 2.10.
6. **The Product Owner chose to force the migration rather than finish it at once (option A)**:
   the locks, the portals' text, the reports, the crash capture and the correlation id before F-03,
   and the existing backend sites migrated as each feature advances. The design and its eight
   forks were approved as recommended the same day.

## Decision

### 1. Two destinations, one code

1. **What a user reads.** A user of the administration or the client portal reads, on a failure,
   only text from that portal's catalog, chosen by the failure's code (decision 5).
2. **What an operator reads.** The Maintainer traces and resolves a failure from its log line and
   its report, which carry the same code (decisions 3 and 4).
3. Nothing else is a destination: no third tool, and no text a portal takes from the server.

### 2. Every failure of the four applications carries a registered code

1. **Scope.** Every failure of the API, the workers and both portals, answered or not, raised or
   returned, carries a code of the registry of ADR-0047 decision 1. A defect, an unreachable branch
   included, gets a code of its own: granularity is per cause (the Product Owner's rule of
   2026-11-20), and the frequency of a case does not decide.
2. **Same registry, same entry.** A failure no user reads is an entry like any other, with
   `fronts: []`, as the `platform` and `credentials` domains already hold
   (`packages/shared/src/error-registry/definition.ts:84-97`).
3. **Category and level.** The category is the failure's nature, one of the thirteen of ADR-0047
   decision 1.5; its status is the category's, read only if the failure is ever answered. The
   level follows the category by the rule of ADR-0047 decision 2.9: `not_implemented`, `upstream`,
   `unavailable`, `configuration` and `internal` at `error`, every other category at `warn`. No
   fourteenth category and no `severity` field.
4. **A domain is the failure's subject, never the deployable.** A code the API and the workers both
   raise lives once. The process codes `UNCAUGHT_EXCEPTION` and `UNHANDLED_REJECTION` join
   `platform`; a new domain file (`cache`, `queue`, `outbox`, `tenancy`, `publishing`, …) opens
   with the first code of its subject, as registry gate R1 holds.
5. **Naming.** A code names its subject first, then what happened (`CACHE_READ_FELL_BACK`), one
   code per cause (ADR-0047 decision 1.3); `common` holds only the generic conditions it holds now.
6. **A portal has no second vocabulary.** A failure a portal raises itself (a fetch that did not
   answer, a page that cannot load its data) is `RegisteredError.of(<TABLE>.<CODE>)` with an entry
   that names that portal in `fronts`.

### 3. How a log line carries its code

1. **The rule, now.** `errors/log-carries-code` refuses an `error`, `warn` or `fatal` call on a
   logger (an identifier or member whose last name is `log` or `logger` or ends in `Logger`,
   `request.log` and `fastify.log` included) whose first argument is neither an object literal
   holding `code` with a value that is not a string literal or a template, nor one that spreads
   `failureLogFields(…)`.
2. **`failureLogFields(error: unknown)`** is a pure function of the registry, in
   `packages/shared/src/error-registry/`. It returns `{ code, err }` and the error's declared
   parameters, and `INTERNAL_ERROR`, the original value kept in `err`, for a value that carries no
   registered code. The core imports it from the shared kernel, as the architecture canon allows,
   and `LoggerPort` keeps `warn` and `error` (`packages/ports/src/LoggerPort.ts:21-40`).
3. **The message stays the call site's.** A line's `message` is the fixed English text of its call
   site; the registry's message is what an operator reads beside it (ADR-0047 decision 3.3).
4. **The type, at zero.** When the rule counts zero in `packages/core`, the context parameter of
   `LoggerPort` becomes `{ readonly code: string } & Record<string, unknown>` and its
   `warn(message)` overload goes; when it counts zero in a deployable, that deployable's logger
   factory returns the same type. The compiler then holds what the rule held, and the rule retires
   there.

### 4. Every application reports its failures

1. **The tool.** Sentry or GlitchTip per environment, by its DSN with the same SDK, and an OTLP
   backend when one is configured (Context 4). No third tool.
2. **One owner: the logger factory's error hook.** Each backend logger factory
   (`apps/api/src/lib/logger.ts`, `packages/observability/logger/src/index.ts`) reports every line
   at `error` or above itself, through pino's `hooks.logMethod`
   ([pino, "hooks"](https://github.com/pinojs/pino/blob/main/docs/api.md)). The report carries the
   line's `code` as the tag `error.code` and as its fingerprint, so one cause is one issue
   ([Sentry, fingerprinting](https://docs.sentry.io/platforms/javascript/guides/express/enriching-events/fingerprinting/);
   [Sentry, scopes](https://docs.sentry.io/platforms/javascript/guides/node/enriching-events/scopes/)).
   The reporter is injected, `FailureReporter`, a two-method interface of `@observability/logger`,
   and a test passes a no-op. One call writes the line and the report, so they cannot disagree.
3. **The span.** Where OpenTelemetry runs (the API and the workers), the same hook sets
   `error.type` to the code on the active span
   ([OpenTelemetry, recording errors](https://opentelemetry.io/docs/specs/semconv/general/recording-errors/)).
   The portals' OpenTelemetry stays with OTEL-IN-EVERY-APPLICATION (fork 3).
4. **One Node reporter package.** `@observability/sentry-node` mirrors `@observability/sentry-next`:
   one `initSentry`, one `beforeSend`, one `FailureReporter`. The API and the workers both start
   it, and the workers gain `SENTRY_DSN` and its environment. `@sentry/node` comes through its
   catalog pin, so no version moves, and the dependency audit record names the new declaring
   manifest.
5. **An answered failure reports once.** `sendProblem` calls no reporter of its own: its `error`
   line is reported by the hook.
6. **Crashes.** Each backend deployable installs `installCrashHandlers({ logger, flush })` from its
   entry point once its logger exists. An uncaught exception writes one `fatal` line with
   `UNCAUGHT_EXCEPTION`, flushes the reporter and exits 1; an unhandled rejection does the same
   with `UNHANDLED_REJECTION`, in every environment (fork 4). Node states that resuming after an
   uncaught exception is not safe, and by default turns an unhandled rejection into one
   ([Node.js, process, "Warning: Using 'uncaughtException' correctly"](https://nodejs.org/api/process.html)).
   Sentry's `OnUncaughtException` and `OnUnhandledRejection` integrations are left out of
   `defaultIntegrations`: the second defaults to `mode: 'warn'` and registers a listener, which
   keeps a process alive after an unhandled rejection only when a DSN is set
   ([Sentry, OnUnhandledRejection](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/unhandledrejection/);
   [Sentry, OnUncaughtException](https://docs.sentry.io/platforms/javascript/guides/node/configuration/integrations/onuncaughtexception/)).
   With one owner, a process behaves the same with or without a DSN.
7. **The portals.** The browser logger (`packages/observability/browser-logger`) gains an adapter
   from `@observability/sentry-next` that reports `error` with the code; each portal's
   `[locale]/error.tsx` reports through it, and `GlobalErrorDocument` takes its text from the
   catalog. On the server a portal reports through `onRequestError` and its logger.

### 5. What a user of a portal reads

1. **The catalog, by code.** A portal's text for a failure is `errorCodes.<CODE>` of
   `apps/<portal>/messages/<locale>.json`, formatted with the problem's `params`, for a code whose
   entry names the portal in `fronts` (ADR-0047 decision 3.1). Each portal gains the namespace in
   every locale it declares, which enrols it in registry gate R7, and every entry a portal can
   receive names it in `fronts`, the `http` domain's included.
2. **One function per portal.** `failureText(t, failure)`, in `apps/<portal>/lib/errors/`, reads
   the failure's `code` (a problem body read through `ApiError`, or a `RegisteredError` the portal
   raised) and nothing else of it: never `message`, never `detail`, never a server action's string.
3. **The generic text.** Any other failure shows one generic message outside the namespace,
   `errors.generic`, localized, which carries the failure's correlation id as a reference a user
   can give support (fork 5); the id is a random UUID and names nothing (ADR-0047 decision 2.10). A
   code not registered yet, from a route not swept (ADR-0047 decision 2.7), shows it too, never the
   backend's `detail` (fork 1).
4. **The proxy answers the registry's body.** Each portal's proxy route handler answers the problem
   body built from the registry, not one written by hand. `getErrorMessage` and
   `parseApiError(…).message` leave the tree with their last caller, and with them the package's
   own English messages (ADR-0047, Consequences).
5. **Who writes the text.** The writer of each portal slice drafts the English and the Spanish text
   of every message, and the Product Owner approves them in its pull request (fork 8).
6. **Before the routes.** Each portal moves to its catalog before F-03, ahead of the routes it
   reads; the generic text covers a route until it is swept (decision 12.4).

### 6. The correlation id

1. **The API's is the request id** (ADR-0047 decision 2.10). The metrics `preHandler` sets none of
   its own: `generateCorrelationId` and its per-instance map leave `apps/api/src/metrics/apiMetrics.ts`,
   and a failure answered after `preHandler` logs and answers a `correlationId` equal to its
   `requestId`.
2. **It travels with the work.** A job carries the correlation id of the request that enqueued it,
   set by the producer; a startup, a scheduled task or a crash generates one per unit of work with
   `createCorrelationId` (`apps/api/src/lib/errors/correlationId.ts`).
3. **A portal's line** carries the problem body's `correlationId`, and so does its generic text
   (decision 5.3).

### 7. Lock 1: nothing new enters

1. **Five rules**, in `packages/eslint-plugin-errors` beside `errors/no-inline-error` and syntactic
   as it is. Each has its own named exclusion list in `scripts/testing/lib/error-scope.mjs` and its
   block in `eslint.config.ts` built from that list. Each covers the backend and the fronts but
   `errors/portal-text-from-catalog`, which covers the fronts only. The fronts are those the list
   names (`apps/admin`, `apps/client`, `packages/ui`, `packages/api-errors`, `packages/i18n`,
   `packages/query-client`, `packages/observability/browser-logger`), tests, stories and
   end-to-end files excluded.

| Rule                              | Refuses                                                    | Audit count | Dies when                                                 |
| --------------------------------- | ---------------------------------------------------------- | ----------- | --------------------------------------------------------- |
| `errors/no-runtime-error`         | a runtime error class constructed: `Error`, `TypeError`, … | 419         | never while the language lets a file construct an `Error` |
| `errors/no-string-failure`        | a failure returned or typed as a string literal            | 719         | `Result`'s error parameter accepts only a coded error     |
| `errors/no-failure-vocabulary`    | a failure identifier kept outside the registry             | 25          | never while a name is free to choose                      |
| `errors/log-carries-code`         | an `error`, `warn` or `fatal` line with no registered code | 772         | when its logger type requires `code` (decision 3.4)       |
| `errors/portal-text-from-catalog` | a portal's text on a failure from outside its catalog      | about 230   | never while a front can read an error's `message`         |

2. **The shapes.** A string failure is `Result<…, "LIT">` or a string union named `*Error`,
   `*Reason`, `*Failure` or `*Code`. A failure vocabulary is a constant such as `X_ERROR`, an
   object of strings named `*_ERRORS` or an enum such as `FooCode`, outside the registry's own
   tables. A runtime error is any construction of one, raised or rejected.
3. **Birth.** Each rule is born in a pull request that converts nothing, with its frozen list:
   ESLint's bulk suppressions in `eslint-suppressions.json` and a birth row in
   `scripts/testing/error-sites-history/`. The sites gate holds every rule born, as it holds
   `errors/no-inline-error`, and gains their names. The counts above are the audit's lexical counts
   at `457c1a03f`; a birth counts what ESLint reports.
4. **One shape, one rule.** No node is reported by two rules: `err("…")` stays
   `errors/no-inline-error`'s, and a `new Error` is only `errors/no-runtime-error`'s. Each rule's
   tests run the other rules' invalid fixtures and expect nothing.
5. **Red path of each birth.** `pnpm lint` exits 1 on a site planted in a scope file (a
   `throw new Error("x")` for the first rule), and the sites gate's rule S4 exits 1 with the rule
   turned off for one file.
6. **What no rule sees** is stated in each rule's header and in fitness #57's block: an alias of
   `Error` built through `Reflect.construct`; a log call through a renamed function; a portal text
   passed through a helper the rule does not know (the audit left 89 such sites unclassified); a
   Zod message (not measured).
7. All of it runs in `pnpm check:errors` (fitness #57) and `pnpm lint`; no new fitness number.

### 8. Lock 2: a file a pull request changes leaves at zero

1. **Sites gate rule S11**, in `scripts/testing/error-sites-gate.mjs` (a guarded path), run by
   `pnpm check:errors`. It reads git's changed files against the base, a renamed file under its old
   path (S6a), and the head's entries of every `errors/` rule.
2. **Verdicts.** It fails (exit 1) when a file whose content the pull request changed, or a file it
   added, holds an entry of any `errors/` rule, and names the file, each rule, its count and the
   command that lists its sites. It fails closed (exit 3) when the base cannot be resolved or a git
   call fails. With no base (a push) it is skipped, as rules S6 to S10 are.
3. **Red path.** One line of a frozen file changed without converting it: exit 1; the file
   restored byte for byte (sha256 equal): count 0.
4. **Moves.** A move survives only into a file that ends at zero; a rename with no change of
   content stays free (decision 12.2).
5. **The sweep-end files.** The legacy machinery that leaves only when the sweep ends, in
   `apps/api/src/lib/errors/errorHandler.ts` and `apps/api/src/lib/route-handler/BaseRouteHandler.ts`,
   is first isolated into files of its own, recorded as moves, which no later change needs to
   touch; S11 has no exception list (fork 6).
6. **Dies when** every count of every `errors/` rule is zero; its history is deleted with the
   baseline.

### 9. Lock 3: no feature closes over the sites it owns

1. **The assignment lives in the plan.** One item per owner, `ERROR-SITES-<OWNER>`, in a list
   labelled `Findings of the error sites` under each chain feature's record of
   `docs/product/plan/chain.md` and under each area of `docs/product/plan/areas.md`, and two in
   `docs/product/plan/cross-cutting.md`: `ERROR-SITES-UNIT`, the contexts of no feature this unit
   migrates, and the sweep end's. An item's `Where:` lists directories, a whole one when one owner
   holds it, or files. Ownership is by path, not by context, because a context crosses features:
   `api/admin` alone holds sites of five chain features and three areas (decision 12.3).
2. **A closed feature holds no item.** F-01 and F-02 are closed, and an open item under either
   would turn fitness #56 red, so their files go to the open owner that changes them next or to
   this unit.
3. **Sites gate rule S12**, in the same file, reads the head's entries and the plan through
   `scripts/plan/plan-text.mjs`, the reader fitness #56 uses. It fails (exit 1) on a frozen file
   that no item's `Where:` covers or that two cover, on a covering item that is closed, and on an
   open item whose paths hold no site (the pull request that zeroes it closes it). It fails closed
   (exit 3) when the plan cannot be read or an `ERROR-SITES-*` item has no `Where:`, and it is
   never skipped. Fitness #56 then refuses to close a feature while its item is open.
4. **Red path.** One covering item marked `Closed by #1`: exit 1; one file's path removed from its
   item: exit 1; both restored: count 0.
5. **Areas.** An area carries no state, so lock 3 holds its item only once its feature joins the
   chain. An area's sites wait under its area's item, held by locks 1 and 2, and move to a chain
   feature's item in the pull request that adds that feature to the chain table (fork 2).
6. **The plan's reader is guarded.** `scripts/plan/plan-text.mjs` joins the guarded paths in the
   slice that adds S12 (fork 7): a session that weakened it could hide an item from both S12 and
   fitness #56.
7. **Dies when** every count of every `errors/` rule is zero.

### 10. What every slice holds to

1. Test first; a new gate proves its red path and states its death condition.
2. A change of a rule and a change of a count never share a pull request (ADR-0047 decision 8.4,
   sites gate rule S9), kept whole: every rule is born in a pull request that converts nothing, and
   every conversion lands in one that changes no rule.
3. Every failure a slice adds or changes carries a registered code.
4. A guarded path changes only inside the Maintainer's sensitive-edit window.
5. A slice that adds or changes a gate updates the block of fitness #57 in
   `docs/development/FITNESS_FUNCTIONS.md` (threat, rules held, S11 and S12, residual limits,
   "RETIRES WHEN") in the same pull request, and the block of fitness #56 gains one residual limit:
   the `ERROR-SITES-*` items are ordinary items. Each rule slice sharpens FP-043 of
   `docs/development/FOUNDATION_PRACTICES.md` in place: every failure of every application carries
   a registered code, at zero from the first commit.

### 11. The slices

Each slice is one pull request. Before F-03:

| Slice      | Holds                                                                               |
| ---------- | ----------------------------------------------------------------------------------- |
| P0         | This record, ADR-0047's amendment line and the plan row                             |
| P1         | `failureLogFields`, the `platform` process codes and `DomainError.of`, type tests   |
| P2         | The sweep-end machinery isolated into files of its own, recorded as moves (fork 6)  |
| P3         | `errors/no-runtime-error`                                                           |
| P4         | `errors/no-string-failure`                                                          |
| P5         | `errors/no-failure-vocabulary`                                                      |
| P6         | `errors/log-carries-code`                                                           |
| P7         | `errors/portal-text-from-catalog`                                                   |
| P8         | Lock 2: sites gate rule S11                                                         |
| P9         | Lock 3: sites gate rule S12, the `ERROR-SITES-*` items, the plan's reader guarded   |
| P10        | The correlation id (decision 6)                                                     |
| P11        | `@observability/sentry-node`, the API moved to it, the workers' reports             |
| P12        | The logger factories' error hook and the crash handlers                             |
| P13        | The portals' reports: the browser logger's adapter, `error.tsx`, the global error   |
| P14 to P16 | The administration portal: `errorCodes`, `failureText`, the proxy's body, its texts |
| P17 to P19 | The client portal: the same                                                         |
| P20 to P29 | The contexts of no feature, every rule, one group per pull request                  |

1. **Windows.** P3 to P9 change guarded paths (the rule package, the scope list and the sites gate;
   P9 also the edit hook) and P11 the example environment files, each inside a window the
   Maintainer opens; the other slices change none.
2. **Order.** P3 to P7 run in that order, each a rule pull request with no change of count. P8 and
   P9 come after every birth, so lock 3's items cover every rule's files from the start. P10 to P29
   change counts, each with its history row; from P8 on, a slice that changes a frozen file zeroes
   it, every rule.
3. **The contexts of no feature**, in groups: security and tenancy; the cache and fallback
   adapters; health and monitoring; lib, middleware and outbox; events and CQRS; the observability
   packages; the shared kernel's key ring (`packages/shared/src/channelCredentialsCrypto.ts`,
   `apps/api/src/security/EncryptionService.ts`); `providers/_template`; `core/domain`; and the
   files of `api/infrastructure` and `adapters/db-prisma` that no feature owns.
4. **The workers' publish path.** P11 changes `apps/workers/src/publishWorker.ts` and
   `apps/workers/src/publishHandler.ts`, so lock 2 has it convert both whole, the failure
   identifiers P5 freezes in them included.
5. **The unit closes** when `ERROR-SITES-UNIT` is closed and every slice before F-03 has merged,
   before F-03's first pull request sets that feature in progress.
6. **After F-03.** Each chain feature's slices convert the files of its `ERROR-SITES-F-nn` item,
   every rule, and its closing pull request closes the item; S12 and fitness #56 refuse the closure
   otherwise. The sweep end's item closes with ADR-0047 decision 5.4, in the change that empties
   the last context and removes `AppError`, the `ErrorCode` enum and the legacy helpers.
7. **Size, measured at `457c1a03f`.** Of the 3,485 frozen sites, chain features own 1,108 in 117
   files, areas 2,212 in 371, the contexts of no feature 141 in 30, and the sweep end 24 in 3. Of
   the new kinds, about 481 lexical sites are in the contexts of no feature (about 95 of them
   placed with low confidence, which P9 may move to a feature), 530 in chain features, 626 in
   areas, 73 in `packages/ports`, and 225 in the portals and the front packages, beside about 230
   portal texts.

### 12. The four points of ADR-0047 this record amends

1. **Decision 4.1 and fork 3, the runtime's own `Error`.** Reversed: a construction of a runtime
   error class is a site, of `errors/no-runtime-error`, and a defect carries a code of its own
   (decision 2.1).
2. **Decision 8.6, moves between files.** Under lock 2 a file a move writes into is a changed file
   and must end at zero, so a move survives only into a file that ends at zero; a rename with no
   change of content stays free (decision 8.4).
3. **Decision 8.7, who owns a context.** The owner of a frozen site is an owner of paths, one
   `ERROR-SITES-<OWNER>` item each, covering directories or files, not a feature per context
   (decision 9.1).
4. **Slice 2, the portals move with the routes they read.** Each portal moves to its catalog before
   F-03, ahead of the routes it reads, and shows the generic text for a code not registered yet
   (decisions 5.3 and 5.6).

Everything else of ADR-0047 stands, its decision 8.4 whole.

### Forks of the design, decided

The Product Owner approved the eight as recommended on 2026-11-29; forks 3, 4, 6 and 7 touch a
guarded gate and are the Maintainer's. The option not taken of each is under Alternatives
Considered.

1. **What a portal shows for a route not swept yet** (Product Owner): the generic text, localized.
   Decision 5.3.
2. **The code of an area** (Product Owner): it waits under its area's item, held by locks 1 and 2.
   Decision 9.5.
3. **The OTLP side of the report** (Maintainer): `error.type` on the active span where
   OpenTelemetry runs; the portals' OpenTelemetry stays with its own plan row. Decision 4.3.
4. **An unhandled rejection** (Maintainer): recorded, reported, and the process ends, in every
   environment. Decision 4.6.
5. **The correlation id in the generic message** (Product Owner): shown, as a reference for
   support. Decision 5.3.
6. **Lock 2 and the sweep-end files** (Maintainer): isolated before S11, with no exception list.
   Decision 8.5.
7. **The plan's reader** (Maintainer): `scripts/plan/plan-text.mjs` joins the guarded paths.
   Decision 9.6.
8. **The Spanish text** (Product Owner): drafted by the writer, approved by the Product Owner in the
   pull request. Decision 5.5.

## Rationale

- **One code from the failure to every reader.** A user's reference for support, an operator's
  search of the logs and a report's issue name the same identifier, so a ticket leads to the line
  and the line to its cause. A destination with text of its own is a second source, and it drifts.
- **Locks, not a sweep alone.** A sweep is overtaken by new code: F-01's closure added 14 failure
  causes and no code while ADR-0047's sweep stood. Lock 1 stops the inflow, lock 2 converts old
  code exactly where a change already reads it, and lock 3 ties what remains to the feature that
  owns it, so the debt cannot outlive its feature unseen.
- **The logger factory reports.** One call writes the line and the report, so they cannot disagree,
  an answered failure is reported once, and a deployable reports whichever path failed.
- **The process ends on a crash.** It is Node's own default and its warning; with one owner, a DSN
  does not decide whether a process survives.
- **By path, not by context.** A context crosses features; a path has one owner the plan can name.
- **A rule now, the type at zero.** The rule holds the code while there are sites to grandfather;
  once there are none, the compiler holds it and the rule retires.

## Alternatives Considered

- **Migrate everything before F-03 (option B).** Not chosen by the Product Owner: treating the
  areas' code as code of no feature adds 2,212 frozen sites and about 626 of the new kinds before
  F-03 (fork 2, option b).
- **Show the backend's `detail` for a code not registered yet** (fork 1, option b): specific, but
  English, and against ADR-0047 decision 3.2. **Sweep the routes each page reads within this
  unit** (fork 1, option c): most of the 3,485 sites before F-03.
- **Instrument both portals with OpenTelemetry here** (fork 3, option b): the reports asked for
  already reach Sentry or GlitchTip, and the portals' tracing keeps its own plan row.
- **Record an unhandled rejection and keep running** (fork 4, option b): a process then behaves
  differently with and without a DSN.
- **A named list of sweep-end files exempt from S11** (fork 6, option b): an exception in a new
  gate.
- **Leave `scripts/plan/plan-text.mjs` unguarded, pinned by its tests** (fork 7, option b): a hook
  is made stricter, never looser.
- **The Product Owner writes the Spanish text** (fork 8, option b): the writer drafts both, as the
  translated requests are drafted, and the approval in the pull request decides the text.
- **A fourteenth category or a `severity` field for failures no user reads.** Rejected: the
  category already decides the level.
- **A registry, or a domain, per deployable.** Rejected: a code the API and the workers both raise
  would live twice.
- **A report sent from each failure site.** Rejected: a site that logs and does not report, or
  reports and does not log, is a second path; the hook makes one call do both.

## Consequences

- **Before F-03** this unit converts the 141 frozen sites in 30 files of the contexts of no
  feature and about 481 sites of the new kinds in them, and about 104 text sites of the
  administration portal and about 123 of the client portal; F-03 does not open before
  `ERROR-SITES-UNIT` closes.
- **Every later feature converts its own files** before it closes: 1,108 frozen sites in 117
  files across the chain at `457c1a03f`, beside the new kinds lock 1 freezes in them.
- **A change that touches a frozen file converts the whole file**, every rule, so a small change
  grows where old code is touched; its history row records it.
- **A user reads a less specific text** for a route not swept yet: the generic message, localized,
  with the correlation id to give support, in place of an English sentence of the backend.
- **Every `error` line reports.** The plan row ERROR-LINES-AND-REPORTS-HAVE-NO-VOLUME-LIMIT
  (`docs/product/plan/cross-cutting.md:632`) holds that nothing limits how many lines or reports
  the API writes; P12 reads it and either meets it or states why not.
- **A process ends on an unhandled rejection** in every environment, with or without a DSN, after
  one `fatal` line and one report.
- **The workers report**, with a DSN and an environment of their own.
- **The registry passes ADR-0047's review threshold** (about 500 codes, or 60 in a domain file):
  about 5,650 lexical sites at birth are converted. The first slice that brings the registry past
  400 codes says so in its pull request.
- **The `ERROR-SITES-*` items are ordinary plan items**, read by fitness #56 like any other.

## Legal impact

`none for this record — it adds no personal data, cookie, recipient or retention period, and a code or a correlation id names no person (ADR-0047 decision 1.7 keeps personal data out of a parameter); the slice that starts the workers' reports (P11) updates the @sentry/node row of docs/legal/classification/subprocessors.json, whose purpose names the API alone and whose note names apps/api as its one declaring manifest`

## Support impact

`none for this record — no page under docs/support/ describes a path it touches; each later slice states its own, and the portal slices, whose generic text gives a user a correlation id to quote, say where support looks it up`

## Deployment impact

`none for this record — no repository variable or secret, runtime variable, external account or post-deployment check is added, changed or retired here; the slice that starts the workers' reports (P11) adds SENTRY_DSN and its environment to apps/workers/src/config/env.ts, the example environment files and docs/deployment/DEPLOYMENT_CHECKLIST.md`

## Revisit if

- A deployment reports to a tool other than Sentry, GlitchTip or an OTLP backend: decision 4 is
  amended with OTEL-IN-EVERY-APPLICATION.
- pino removes or changes `hooks.logMethod`: decision 4.2 is read again.
- Node changes its default for an unhandled rejection, or Sentry's integrations stop keeping a
  process alive after one: decision 4.6 and fork 4 are read again.
- The registry passes about 500 codes or a domain file about 60: ADR-0047's review applies, sooner
  under this record.
- A portal other than the two, or a front with a locale of its own, is added: decision 5 extends
  to it.
- An edge the API trusts sets a request id that should name the request: decision 6 follows
  ADR-0047 decision 2.10 when that is amended.
- Every count of every `errors/` rule is zero: S11, S12 and the frozen lists retire, and each rule
  whose death condition is a type retires where that type holds.

## Risks and Mitigations

| Risk                                                       | Mitigation                                                                       |
| ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| The error hook floods the reporter                         | One fingerprint per code makes a cause one issue; P12 reads the volume row       |
| Lock 2 turns a small change into a whole file's conversion | Accepted: the cost lands where code is already read; the history row records it  |
| A rule weakened inside its window lowers a count later     | ADR-0047 decision 8.4 is kept; the rules and the plan's reader are guarded paths |
| A shape no rule sees lets a failure out                    | Each rule's header and the block of fitness #57 name what it cannot see          |
| The audit's lexical counts differ from ESLint's            | A birth counts what ESLint reports; the audit's counts only size the work        |
| About 95 sites of no feature have a doubtful owner         | P9 reads them and may move them to a feature's item                              |
| The generic text hides a cause from a user                 | It shows the correlation id, which leads support to the line and the report      |
| A process ends on a rejection that did no harm             | One `fatal` line and one report name it; Node's default does the same            |

## References

- [ADR-0047](ADR-0047-central-error-system.md), the record this one amends
- [cross-cutting.md](../product/plan/cross-cutting.md): EVERY-ERROR-GOES-THROUGH-THE-ERROR-SYSTEM,
  the plan row of this unit; OTEL-IN-EVERY-APPLICATION; ERROR-LINES-AND-REPORTS-HAVE-NO-VOLUME-LIMIT;
  KEY-RING-REFUSALS-ARE-PLAIN-ERRORS; WORKER-FAILURE-CODES-OUTSIDE-THE-REGISTRY
- [FITNESS_FUNCTIONS.md](../development/FITNESS_FUNCTIONS.md), fitness #56 and #57
- [FOUNDATION_PRACTICES.md](../development/FOUNDATION_PRACTICES.md), FP-043
- The external sources (pino, Sentry, OpenTelemetry, Node.js) are linked where decision 4 cites them
