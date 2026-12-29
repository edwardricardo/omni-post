# OmniPost Documentation

OmniPost is a multi-channel social media content management system: content is written once and published to the platforms of the `Provider` enum in `infra/prisma/schema.prisma` that have an adapter under `packages/providers/` (X, Instagram, Facebook, YouTube, Snapchat, Telegram, Pinterest, LinkedIn, Bluesky, Threads). The enum's other value, TikTok, is a Platform the catalog (`packages/shared/src/providers/providerConfig.ts`) holds as `coming_soon`: nothing connects a TikTok account or publishes to one.

This page indexes the living documents under `docs/`. [`CLAUDE.md`](../CLAUDE.md) at the repository root holds the development commands, the project structure and the rules of the fitness checks, whose inventory is in [Fitness Functions](development/FITNESS_FUNCTIONS.md).

## Start here

| Document                                                        | What it covers                                                                                                                      |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| [Getting Started](development/getting-started.md)               | Setup, environment, Docker services, local storage, tracing and mail, Turborepo, git and pull requests, troubleshooting             |
| [Environment Variables](deployment/ENVIRONMENT_VARIABLES.md)    | Variable reference by category; the plan row DEF-97 (`product/plan/chain.md`) tracks the required ones it misses                    |
| [Testing Infrastructure](development/TESTING_INFRASTRUCTURE.md) | Frameworks, reach, CI, the `node:test` runner, chaos, provider contract and end-to-end tests, gates that cannot fail, open findings |
| [Coding Standards](development/CODING_STANDARDS.md)             | TypeScript, Result, error handling, testing, naming, JSDoc (canon)                                                                  |
| [Governance](GOVERNANCE.md)                                     | The two roles, Product Owner and Maintainer, who holds each and since when, and where decisions are recorded                        |

Quick start, with the versions `package.json` pins (Node `>=26.15.0 <27`, pnpm 12.29.0):

```bash
pnpm install
cp .env.example .env   # fill in every value marked (required)
docker compose up -d   # PostgreSQL, Redis and the local services
pnpm db:up             # starts PostgreSQL and Redis and waits until each answers
pnpm db:migrate
pnpm dev               # API (port 3000) and workers; pnpm dev:admin (3100), pnpm dev:client (3200)
```

## Canon and architecture

The four canon documents are loaded by the `@`-imports of `CLAUDE.md`; the companion beside each, and the saga canon, are read as files.

| Document                                                                     | What it covers                                                                                                                                           |
| ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Architecture Canon](architecture/ARCHITECTURE_CANON.md)                     | Hexagonal, DDD, CQRS, Unit of Work, events, dependency injection                                                                                         |
| [Architecture Canon Reference](architecture/ARCHITECTURE_CANON_REFERENCE.md) | The Unit of Work template, the dependency-injection reference and deviation, how to extend the architecture canon (read as a file)                       |
| [Saga Canon](architecture/SAGA_CANON.md)                                     | The saga rules and their reference, read when a saga is written or changed                                                                               |
| [Coding Standards](development/CODING_STANDARDS.md)                          | TypeScript, testing, naming, JSDoc                                                                                                                       |
| [Coding Standards Reference](development/CODING_STANDARDS_REFERENCE.md)      | The lint rules behind the test rules, the backend test patterns, the `@layer` examples, how to extend the coding standards (read as a file)              |
| [Security Canon](security/SECURITY_CANON.md)                                 | Secrets and environment, tenant isolation, client IP (rate limiting), literal security parameters, dependency audit                                      |
| [Security Canon Reference](security/SECURITY_CANON_REFERENCE.md)             | The rate-limiting rationale, the dependency audit record's obligation, how to extend the security canon (read as a file)                                 |
| [Dependency Audit Record](security/DEPENDENCY_AUDIT_RECORD.md)               | CVE floors, ignored advisories, patches, holds (read as a file)                                                                                          |
| [Fitness Functions](development/FITNESS_FUNCTIONS.md)                        | The inventory and the block of every fitness check, by number (read as a file)                                                                           |
| [Canon Enforcement](development/CANON_ENFORCEMENT.md)                        | What each canon-exception scenario allows, the hot-patch record, the reviewer protocol, each tripwire's reason and the canon-check line (read as a file) |
| [Logging Canon](observability/LOGGING_CANON.md)                              | Logger factories, background tasks, caching                                                                                                              |
| [Logging Canon Reference](observability/LOGGING_CANON_REFERENCE.md)          | What the background scheduler applies, how to extend the logging canon (read as a file)                                                                  |
| [Bounded Contexts](architecture/BOUNDED_CONTEXTS.md)                         | The core packages and what each context owns                                                                                                             |
| [Admin and Customer Parity](architecture/ADMIN_CUSTOMER_PARITY.md)           | Ledger of admin and customer behaviour that must match                                                                                                   |
| [Schema Conventions](architecture/schema-conventions.md)                     | Prisma schema conventions; the client regenerated after every migration                                                                                  |
| [Caching](architecture/caching.md)                                           | Why one cache port with two adapters; the HTTP response cache                                                                                            |
| [Logging](architecture/logging.md)                                           | Logger threat model and redaction                                                                                                                        |
| [Secrets and Environment](architecture/secrets-and-env.md)                   | Typed env modules, test environment, secret handling rationale                                                                                           |
| [OpenAPI Document](architecture/openapi-migration.md)                        | Route schemas to the OpenAPI document the API projects, and its two dumps: the ZAP scan's document and the route table                                   |
| [Canon Research Index](architecture/CANON_RESEARCH_INDEX.md)                 | The research sources behind each canon rule                                                                                                              |
| [Service Level Objectives](observability/SLO.md)                             | SLOs and the Prometheus queries behind them                                                                                                              |
| [React Standards](frontend/REACT_STANDARDS.md)                               | Component code, component JSDoc, the story requirement and the map to the frontend rules                                                                 |
| [Frontend Standards](standards/frontend-standards.md)                        | Detailed rules for `apps/admin` and `apps/client`, the backend contract, MSW in client tests and the proxy smoke test                                    |

## Security

| Document                                                                   | What it covers                                                                                 |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Security Architecture](architecture/SECURITY.md)                          | Authentication, MFA, RBAC, encryption, rate limiting, audit                                    |
| [Authentication](security/AUTH.md)                                         | Cookie authentication for the admin and client apps                                            |
| [Multi-Tenant Guards](security/MULTI_TENANT_GUARDS.md)                     | Tenant guard, row level security and the tenant-scoped model list                              |
| [Multi-Tenant Audit 2026-05-27](security/MULTI_TENANT_AUDIT_2026-05-27.md) | Retrospective audit of the tenant-scoped adapters                                              |
| [Secrets](security/SECRETS.md)                                             | Where every secret lives, how to rotate it, the database-stored classes A to E                 |
| [Secrets Rotation Runbook](security/T0A_SECRETS_ROTATION_RUNBOOK.md)       | The rotation procedure; not yet executed (SECRETS-ROTATION-GOLIVE)                             |
| [Dependency Audit Policy](security/dependency-audit-policy.md)             | When an advisory may be ignored; pinning a version, raising a CVE floor, patching a dependency |
| [Security Testing Framework](security/SECURITY_TESTING_FRAMEWORK.md)       | The `security/tests` suites; read its status note first                                        |

## API

The route reference is generated: [`apps/api/route-table.json`](../apps/api/route-table.json) holds the path of every route the OpenAPI document lists, and where `API_DOCS_ENABLED` is set the running API serves that document, with the methods of each path, at `/docs/json`. `docs/api/` keeps one hand-written page, the saga page below.

| Document                             | What it covers                                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [API Reference](architecture/API.md) | Hand-written guide to a subset of the generated table's routes; it says so at its top, and the plan row API-REFERENCE-COVERAGE (`product/plan/cross-cutting.md`) holds what it should cover |
| [Saga Orchestration](api/saga.md)    | Saga API and step classes                                                                                                                                                                   |
| [Error Codes](api/ERROR_CODES.md)    | Generated: every code of the error registry, by domain, with its status and message; `pnpm check:errors` fails when it is stale                                                             |

## Development

| Document                                                                               | What it covers                                                   |
| -------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| [Testing Re-foundation Measurements](development/TESTING_REFOUNDATION_MEASUREMENTS.md) | Toolchain-lag and OSV measurements of the testing re-foundation  |
| [Foundation Practices](development/FOUNDATION_PRACTICES.md)                            | Practices the next application adopts from its first commit      |
| [Saga Test Suites](development/saga-test-suites.md)                                    | Running the saga test suites                                     |
| [Knip Baseline](development/knip-baseline.md)                                          | The dead-code gate and its ratchet; the jscpd duplicate baseline |
| [Env Backup and Restore](development/ENV_BACKUP.md)                                    | Backing up and restoring `.env`                                  |
| [Admin to Client Migration Guide](development/ADMIN_TO_CLIENT_MIGRATION_GUIDE.md)      | Admin fixes and patterns mapped to `apps/client`                 |
| [Technical Stack](technical/DEPENDENCIES.md)                                           | Stack reference with measured versions, updated with each change |

## Deployment

| Document                                                     | What it covers                                                                                                                                                                                |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Deployment Checklist](deployment/DEPLOYMENT_CHECKLIST.md)   | What an operator configures before a deployment and verifies after it                                                                                                                         |
| [Deployment Inventory](deployment/DEPLOYMENT_INVENTORY.md)   | Generated (`pnpm deployment:inventory`, checked by `pnpm check:deployment`): every name the workflows and the environment schemas read, and the checklist row or classification that holds it |
| [Environment Variables](deployment/ENVIRONMENT_VARIABLES.md) | Variable reference                                                                                                                                                                            |
| [Image Build Model](deployment/image-build-model.md)         | How the `api` and `workers` images reach a production tree                                                                                                                                    |
| [Container Base Images](deployment/base-images.md)           | The images' distroless bases, their digest pins and what verifies them                                                                                                                        |

## Runbooks

| Document                                                                     | What it covers                                                            |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| [API Error Rate](runbooks/alert-api-error-rate.md)                           | Alert `ApiErrorRateHigh`                                                  |
| [API Latency](runbooks/alert-api-latency.md)                                 | Alert `ApiLatencyP99High`                                                 |
| [Outbox Lag](runbooks/alert-outbox-lag.md)                                   | Alert `OutboxLagHigh`                                                     |
| [Saga Timeout](runbooks/alert-saga-timeout.md)                               | Alert `SagaTimeoutSpike`                                                  |
| [MFA Backup Code Reuse](runbooks/alert-mfa-backup-code-reuse.md)             | Alert `MfaBackupCodeReuseRejected`                                        |
| [Chaos: Saga Step Retry](runbooks/chaos-saga-step-retry.md)                  | Chaos scenario of a transient saga step failure                           |
| [Provider Contract Failure](runbooks/provider-contract-failure.md)           | A failing provider contract test; its nightly alert is not wired          |
| [Channel Credentials Unreadable](runbooks/channel-credentials-unreadable.md) | The workers cannot read a channel's stored credentials; no alert is wired |

## Features

| Document                                                                                | What it covers                                                                                                                              |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| [AI models by task](features/ai-models-by-task.md)                                      | Which AI model writes, searches the web, reads or creates images, creates video and translates; what each provider keeps; models that leave |
| [Plans and add-ons on sale](features/plans-on-sale.md)                                  | What each of the two plans holds, what is paid apart and its price, and on which Platforms each function works                              |
| [Provider Capabilities](features/provider-capabilities.md)                              | Capability matrix, per-provider details, authentication, rate limits, the adapter interface, adding a provider                              |
| [Billing Gateways](features/billing-gateways.md)                                        | Payment gateways and country routing                                                                                                        |
| [Media Storage](features/media-storage.md)                                              | Storage configuration, private access, health and upload limits                                                                             |
| [Bulk Scheduling Redesign](features/bulk-scheduling-redesign.md)                        | Post targeting model and bulk scheduling                                                                                                    |
| [Templates](features/templates.md)                                                      | Template engine, A/B testing, versioning                                                                                                    |
| [Tenant Isolation Composite FK](features/tenant-isolation-composite-fk/proposal.md)     | Tenant isolation by construction: denormalized `accountId` with composite foreign keys                                                      |
| [Tenant Context at Boundaries](features/tenant-context-at-boundaries/proposal.md)       | Tenant context established at entry boundaries instead of per-call system-context wraps                                                     |
| [Tenant Context Coverage Harness](features/tenant-context-coverage-harness/proposal.md) | Runtime harness that finds every surface reaching the tenant guard with no bound context                                                    |
| [Project-Scoped Tenant Guard](features/project-scoped-tenant-guard/rollout-plan.md)     | Sequential guard rollout to the 9 `projectId`-only models, ranked by importance and complexity                                              |
| [Audit Actor Polymorphism](features/audit-actor-polymorphism/proposal.md)               | Audit rows attributed to an admin, customer or system actor, so customer rows are no longer dropped                                         |
| [Saga Engine Terminal Hygiene](features/saga-engine-terminal-hygiene/proposal.md)       | Saga terminal states that tell the truth about compensation, and recovery that owns every row                                               |
| [Rate-Limit Integrity](features/auth-rate-limit-integrity/proposal.md)                  | Rate-limit buckets keyed by client IP, matched route and method; per-principal keying stated as intent only                                 |
| [Principal-Derived Authority](features/principal-derived-authority/proposal.md)         | Authority derived from the authenticated principal, never from client-controlled input                                                      |

## Product and plan

| Document                                         | What it covers                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------ |
| [Plan](product/PLAN.md)                          | The plan: every feature in dependency order, and where each old row went |
| [Audit Methodology](audits/AUDIT_METHODOLOGY.md) | Method of the full-repository audits                                     |

## Reports

Live ledgers, updated as work lands:

| Document                                                      | What it holds                                        |
| ------------------------------------------------------------- | ---------------------------------------------------- |
| [Review Suggestions Book](reports/review-suggestions-book.md) | Review suggestions kept for later, with their status |
| [Unused Code Inventory](reports/UNUSED_CODE_INVENTORY.md)     | Unused code, classified, with its disposition        |

Dated evidence, cited by ADRs and fitness checks:

| Document                                                           | What it records                                         |
| ------------------------------------------------------------------ | ------------------------------------------------------- |
| [CI Cache Integrity Audit](reports/CI_CACHE_INTEGRITY_AUDIT.md)    | Integrity of the CI caches                              |
| [RLS Posture Red Baseline](reports/RLS_POSTURE_RED_BASELINE.md)    | Row level security observed failing before the app role |
| [Tenant RLS A/B Measurement](reports/TENANT_RLS_AB_MEASUREMENT.md) | Tenant isolation measurement on the post trio           |

## Legal, compliance and support

The inventories under `legal/inventories/` and the support index and non-features pages are generated (`pnpm legal:inventory`, `pnpm support:index`) and checked in CI (`pnpm check:legal`, `pnpm check:support`); never edit them by hand.

| Document                                                                            | What it covers                                                               |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [Legal Facts Register](legal/README.md)                                             | How the register grows, its inventories and pending decisions                |
| [Processing Register](legal/REGISTER.md)                                            | Record of processing activities (GDPR art. 30)                               |
| [Personal Data Inventory](legal/inventories/personal-data.generated.md)             | Generated: database fields that may hold personal data                       |
| [Cookies and Storage Inventory](legal/inventories/cookies-and-storage.generated.md) | Generated: cookies and browser storage keys                                  |
| [OAuth Scopes Inventory](legal/inventories/oauth-scopes.generated.md)               | Generated: OAuth scopes requested per provider                               |
| [Subprocessors Inventory](legal/inventories/subprocessors.generated.md)             | Generated: third-party services the product sends data to                    |
| [Data Retention Calendar](compliance/RETENTION_CALENDAR.md)                         | Retention window per data type and the job that enforces it                  |
| [Support Documentation](support/README.md)                                          | Generated index: one page per feature, and where to look when a ticket opens |
| [Non-features and Coverage](support/NON_FEATURES.md)                                | Generated: every capability candidate and the support page that covers it    |
| [Support Page Template](support/_TEMPLATE.md)                                       | The template every support page follows                                      |

## Architecture decision records

ADRs live in [`technical/`](technical/) as `ADR-NNNN-*.md`; ADR-0001 holds the template. The number 0020 is used twice.

| ADR                                                                           | Decision                                                                            |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [0001](technical/ADR-0001-agent-orchestration.md)                             | Agent orchestration engine and schema-validated provider substrate                  |
| [0002](technical/ADR-0002-hexagonal-architecture.md)                          | Hexagonal architecture (ports and adapters) over modular Fastify                    |
| [0003](technical/ADR-0003-domain-driven-design.md)                            | Domain-driven design: entities, value objects, aggregates, domain events            |
| [0004](technical/ADR-0004-cqrs-command-query-separation.md)                   | CQRS: command and query separation                                                  |
| [0005](technical/ADR-0005-unit-of-work-asynclocalstorage.md)                  | Unit of Work with `PrismaUnitOfWork` and `AsyncLocalStorage`                        |
| [0006](technical/ADR-0006-result-type-over-throws.md)                         | `Result<T, E>` over thrown exceptions across layer boundaries                       |
| [0007](technical/ADR-0007-di-composition-root.md)                             | Dependency injection through the composition root                                   |
| [0008](technical/ADR-0008-saga-pattern-richardson-azure.md)                   | Saga pattern aligned with Richardson and the Azure guidance                         |
| [0009](technical/ADR-0009-permission-enum-to-core-domain.md)                  | The `Permission` enum moves to `@core/domain/auth/`                                 |
| [0010](technical/ADR-0010-ai-contracts-to-core-domain.md)                     | The AI contracts move to `@core/domain/ai/`                                         |
| [0011](technical/ADR-0011-application-services-to-core-workstream.md)         | Closure of the application-services-to-core workstream                              |
| [0012](technical/ADR-0012-fitness-functions-architecture-tests.md)            | Fitness functions as the architecture-test layer in CI                              |
| [0013](technical/ADR-0013-three-logger-factory-model.md)                      | The three-logger factory model and redaction                                        |
| [0014](technical/ADR-0014-multi-tenant-isolation-guards.md)                   | Multi-tenant isolation guards, three layers                                         |
| [0015](technical/ADR-0015-brute-force-protection-port-canon.md)               | Brute-force protection: one port and a Redis adapter                                |
| [0016](technical/ADR-0016-channel-canonical-post-targeting.md)                | Channel-canonical post targeting and the removal of `PublishingQueue`               |
| [0017](technical/ADR-0017-production-build-bundler.md)                        | Production build model: transpile-only, per-package `tsc` emit                      |
| [0018](technical/ADR-0018-dependency-freshness-canon.md)                      | Dependency freshness: latest stable, pinned exact, single version                   |
| [0019](technical/ADR-0019-pnpm-11-migration.md)                               | The pnpm 11 migration                                                               |
| [0020](technical/ADR-0020-audit-actor-exclusive-arc.md)                       | Audit actor polymorphism through an additive exclusive arc                          |
| [0020](technical/ADR-0020-tenant-context-at-boundaries.md)                    | Tenant context established at entry boundaries                                      |
| [0021](technical/ADR-0021-trusted-proxy-peer-model.md)                        | Trusted-proxy peer model instead of hop counting                                    |
| [0022](technical/ADR-0022-rls-enforcement-posture.md)                         | RLS enforcement posture: a non-owner `omnipost_app` role                            |
| [0023](technical/ADR-0023-unit-of-work-result-aware-transaction.md)           | `UnitOfWork.executeResultInTransaction`, a Result-aware transaction seam            |
| [0024](technical/ADR-0024-billing-currency-and-price-catalog.md)              | Billing currency and the per-currency price lists                                   |
| [0025](technical/ADR-0025-payment-gateway-selection-and-country-routing.md)   | Payment gateways configured in Admin, routed by billing country                     |
| [0026](technical/ADR-0026-non-payment-lifecycle.md)                           | Non-payment lifecycle: one billing-access state machine                             |
| [0027](technical/ADR-0027-consumer-sales-and-tax-handling.md)                 | Consumer sales and tax handling                                                     |
| [0028](technical/ADR-0028-storage-configuration-and-media-access.md)          | Media storage: configured in Admin, private buckets, signed reads                   |
| [0029](technical/ADR-0029-media-upload-limits.md)                             | Media upload limits                                                                 |
| [0030](technical/ADR-0030-pricing-model.md)                                   | Pricing model: per connected channel, per workspace, prepaid terms                  |
| [0031](technical/ADR-0031-domain-vocabulary.md)                               | Domain vocabulary: Organization, Workspace, Member, Channel                         |
| [0032](technical/ADR-0032-architecture-gate-dependency-cruiser.md)            | One architecture gate: dependency-cruiser with a shrink-only baseline               |
| [0033](technical/ADR-0033-layer-boundaries-and-composition-root-injection.md) | Layer boundaries: routes receive their dependencies from the composition root       |
| [0034](technical/ADR-0034-credential-model.md)                                | Credential model: placement, one encryption seam, key custody, rotation             |
| [0035](technical/ADR-0035-stories-part-of-creating-ui.md)                     | Stories are part of creating UI                                                     |
| [0036](technical/ADR-0036-dependency-update-cadence.md)                       | Dependency update cadence: security immediate, a Tuesday window, 30-day budget      |
| [0037](technical/ADR-0037-storybook-nextjs-vite-patch-for-next-16-4.md)       | A patched `@storybook/nextjs-vite` 10.6.1 for next 16.4                             |
| [0038](technical/ADR-0038-node-26-ahead-of-lts.md)                            | Node 26 ahead of its LTS date                                                       |
| [0039](technical/ADR-0039-decorative-demolition-coverage-exception.md)        | Decorative-test demolition: a coverage-floor descent under a ledger marker          |
| [0040](technical/ADR-0040-artifact-language-and-role-attribution.md)          | English as the only artifact language; artifacts name roles, never a person         |
| [0041](technical/ADR-0041-dead-code-cards-and-retired-intentions.md)          | Dead code: the cards C1 to C12 and the intentions each deletion retires             |
| [0042](technical/ADR-0042-legal-facts-register-method.md)                     | The legal facts register: its method, from generated inventories to decisions       |
| [0043](technical/ADR-0043-support-documentation-register.md)                  | Support documentation: one page per feature, its stamp, and answers Q1 to Q5        |
| [0044](technical/ADR-0044-feature-ordered-plan.md)                            | One plan ordered by feature and dependency replaces the three old documents         |
| [0045](technical/ADR-0045-instruction-context-budget.md)                      | The instruction context every session loads holds rules; records are read as files  |
| [0046](technical/ADR-0046-feature-closes-with-no-open-item.md)                | No feature closes with an open item under its record                                |
| [0047](technical/ADR-0047-central-error-system.md)                            | One registry of error codes, one error body, and the text of each code in the front |
| [0048](technical/ADR-0048-document-read-budget.md)                            | A budget for what an agent reads of one document                                    |
| [0049](technical/ADR-0049-every-failure-carries-a-registered-code.md)         | Every failure carries a registered code in the four applications                    |
| [0050](technical/ADR-0050-content-syndication-model.md)                       | Content syndication: one piece, its publications per Channel, three entry doors     |
| [0051](technical/ADR-0051-guarded-egress.md)                                  | Every outgoing request of the servers goes through one guarded fetch                |
| [0052](technical/ADR-0052-two-plans-by-workspace.md)                          | Two plans charged by workspace, and add-ons for what costs by use                   |
