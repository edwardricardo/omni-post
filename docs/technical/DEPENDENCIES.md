# OmniPost — Technical Stack Reference

> This document describes the complete technical stack used in OmniPost development. It is intended for developers evaluating the project or onboarding to the team.

> **Currency of the versions.** The versions below were measured on 2026-10-03 against `pnpm-lock.yaml`. A row is updated in the same change that works on its dependency, or in any change that touches it. The lockfile and `pnpm-workspace.yaml` remain the source of truth.

---

## Repository Structure

### Monorepo

| Tool       | Version | Purpose                                   |
| ---------- | ------- | ----------------------------------------- |
| pnpm       | 12.6.0  | Package manager with workspace support    |
| Turbo      | 2.11.14 | Monorepo build orchestration with caching |
| Node.js    | 26      | Runtime (LTS from 2026-10-28; ADR-0038)   |
| TypeScript | 6.0.3   | Language — strict mode throughout         |

### Workspace Overview

| Workspace              | Purpose                                            |
| ---------------------- | -------------------------------------------------- |
| apps/api               | Fastify backend — all business logic, 709 TS files |
| apps/client            | Next.js customer product — 45 pages                |
| apps/admin             | Next.js owner portal — 25 pages                    |
| apps/workers           | BullMQ background job workers — 6 active           |
| packages/ports         | Technology-free interface definitions              |
| packages/shared        | Shared types, events, CQRS primitives              |
| packages/adapters/\*   | Infrastructure adapters (10 packages)              |
| packages/providers/\*  | 10 social platform adapters + shared               |
| packages/ui            | Shared React components                            |
| packages/core          | Cross-cutting concerns (engine, threading)         |
| packages/monitoring    | Circuit breaker, health checks                     |
| packages/observability | Logger, OpenTelemetry instrumentation              |
| packages/api-common    | Shared route utilities, CSV export                 |
| infra/prisma           | Database schema, migrations, client                |

---

## Backend (apps/api)

### Core Framework

| Package                   | Version | Purpose                 | Why Chosen                                                    |
| ------------------------- | ------- | ----------------------- | ------------------------------------------------------------- |
| fastify                   | 5.12.9  | HTTP server             | 2x Express throughput, native TypeScript, schema-first routes |
| fastify-plugin            | 6.0.1   | Plugin system           |                                                               |
| fastify-type-provider-zod | 7.0.0   | Zod schema integration  | Type-safe request/response validation                         |
| @fastify/cookie           | 11.1.5  | Cookie handling         | httpOnly cookies for auth sessions                            |
| @fastify/helmet           | 13.2.1  | Security headers        |                                                               |
| @fastify/swagger          | 9.9.6   | OpenAPI spec generation |                                                               |

### Architecture

**Pattern:** Hexagonal Architecture (Ports and Adapters) + DDD + CQRS + Saga + Outbox

The domain layer imports nothing external — no Prisma, no Fastify, no Redis. Application use cases depend only on port interfaces. Infrastructure adapters implement those ports. This means swapping, adding, or removing a provider requires zero changes to business logic. The Post aggregate does not know if it's publishing to X or Bluesky.

**CQRS:** Commands (mutations) return `Result<T, Error>`, go through UnitOfWork, and dispatch domain events. Queries return DTOs directly from read-optimized repositories. Each can be scaled independently.

**Saga pattern:** Coordinates multi-step publishing across platforms. Each step is a local transaction with compensating actions.

**Outbox pattern:** Domain events are written to the outbox in the same DB transaction as the aggregate save. A relay process dispatches them to BullMQ queues.

### Database

| Package            | Version     | Purpose                | Why Chosen                           |
| ------------------ | ----------- | ---------------------- | ------------------------------------ |
| @prisma/client     | 7.10.1      | Generated query client | Type-safe queries from schema        |
| @prisma/adapter-pg | 7.10.1      | Driver adapter (pg)    | Prisma 7 queries run through `pg`    |
| prisma             | 7.10.1      | ORM + migrations       | Migration tooling, introspection     |
| postgresql         | 16 (Docker) | Primary database       | ACID, JSON support, mature ecosystem |

**Schema size:** 98 models. This reflects actual business complexity: post publication across 10 providers with approvals, campaigns, recurring schedules, analytics ingestion, inbox sync, AI enrichment, billing, and referrals.

### Authentication

| Package              | Version | Purpose                          |
| -------------------- | ------- | -------------------------------- |
| jsonwebtoken         | 9.0.3   | JWT signing/verification         |
| argon2               | 0.45.2  | Password hashing (argon2id)      |
| @node-saml/node-saml | 5.2.0   | SAML 2.0 SSO                     |
| openid-client        | 6.9.1   | OpenID Connect (PKCE)            |
| otplib               | 13.6.0  | TOTP MFA                         |
| qrcode               | 1.5.4   | QR code generation for MFA setup |

**Two separate auth systems:**

- `AdminUser` — owner portal (SUPER_ADMIN, ADMIN, SUPPORT roles). Separate JWT secret, `admin-session` cookie.
- `CustomerUser` — customer product (OWNER, MANAGER, MEMBER, VIEWER roles). Separate JWT secret, `customer-session` cookie.
  A customer token cannot access admin routes by design — cryptographic separation, not just route separation.

### Queue / Background Jobs

| Package | Version | Purpose      | Why Chosen                                              |
| ------- | ------- | ------------ | ------------------------------------------------------- |
| bullmq  | 6.7.13  | Job queue    | Redis-backed, TypeScript-native, enterprise reliability |
| ioredis | 5.11.1  | Redis client | Required by BullMQ                                      |

**16 queue names** (`QUEUE_NAMES` in `packages/adapters/queue-bullmq/src/constants.ts`):

| Queue                     | Purpose                                        |
| ------------------------- | ---------------------------------------------- |
| PUBLISH                   | Post delivery to provider APIs                 |
| DEAD_LETTER_QUEUE         | General failed operations                      |
| FAILED_OPERATIONS_DLQ     | Circuit breaker failures (no producer)         |
| ANALYTICS_AGGREGATION     | Analytics data ingestion (every 6h)            |
| REPORT_GENERATION         | Scheduled report generation                    |
| RECURRING_POSTS           | Recurring post creation from templates         |
| INBOX_SYNC                | Message polling from providers (every 30min)   |
| MENTION_INGEST            | Brand-listening search polling                 |
| BULK_SCHEDULE             | Bulk CSV scheduling, one job per row           |
| BULK_SCHEDULE_DEAD_LETTER | Bulk-schedule rows failed after retries        |
| DETECT_REPURPOSE          | Autonomous high-performer detection            |
| GENERATE_REPURPOSE        | AI variant generation for repurposing          |
| TRIAGE_INBOX              | AI message classification and reply suggestion |
| TREND_RADAR               | Trending topic fetch and relevance scoring     |
| AUTO_RENEWAL              | Expired trials to paid subscriptions (daily)   |
| GATEWAY_SWITCH            | Reminder and suspend jobs of a gateway switch  |

### AI / LLM

| Package               | Version | Purpose           | Why Chosen                                     |
| --------------------- | ------- | ----------------- | ---------------------------------------------- |
| openai                | 7.71.0  | OpenAI API client | GPT-4 for content generation, primary provider |
| @google/genai         | 1.20.0  | Google Gemini API | Fast fallback, cost-efficient for simple tasks |
| (Perplexity via REST) | —       | Perplexity Sonar  | Web-aware predictions, no SDK needed           |

**Provider routing:** Automatic selection based on task type. Content generation routes to OpenAI. Predictions route to Perplexity. Fast tasks route to Gemini. Rate limiting per provider with intelligent fallback to next available.

### Email

| Package           | Version | Purpose                               |
| ----------------- | ------- | ------------------------------------- |
| (Resend via REST) | —       | Email delivery (native fetch, no SDK) |

Transactional email bodies are Handlebars templates rendered by `EmailTemplateEngine`, a subclass of the `BaseTemplateEngine` in `packages/shared` (handlebars 4.7.10), so email rendering adds no dependency of its own.

### Payment

| Package                 | Version | Purpose                             |
| ----------------------- | ------- | ----------------------------------- |
| stripe                  | 23.3.0  | Stripe payment adapter              |
| @paddle/paddle-node-sdk | 3.13.0  | Paddle adapter (Merchant of Record) |

Both behind the `PaymentAdapter` port (`packages/ports/src/PaymentAdapter.ts`). The gateway registry (`apps/api/src/infrastructure/billing/GatewayAdapterRegistry.ts`) builds each gateway whose key and webhook secret are both set, and an account is billed by the gateway stored on it (`Account.gatewayProvider`, Stripe by default), which a checkout on the other gateway or the customer's gateway switch changes.

### Storage

| Package                       | Version  | Purpose                  |
| ----------------------------- | -------- | ------------------------ |
| @aws-sdk/client-s3            | 3.1187.0 | S3-compatible storage    |
| @aws-sdk/s3-presigned-post    | 3.1187.0 | Direct upload presigning |
| @aws-sdk/s3-request-presigner | 3.1187.0 | Download URL presigning  |

### Validation

| Package              | Version | Purpose                                           |
| -------------------- | ------- | ------------------------------------------------- |
| zod                  | 4.6.5   | Schema validation — TypeScript-native, composable |
| isomorphic-dompurify | 4.10.0  | HTML sanitization                                 |

### Observability

| Package                                   | Version | Purpose                                           |
| ----------------------------------------- | ------- | ------------------------------------------------- |
| @opentelemetry/sdk-node                   | 0.302.0 | OpenTelemetry SDK                                 |
| @opentelemetry/sdk-trace                  | 3.1.2   | Span processors and exporters, for the redaction  |
| @opentelemetry/api                        | 1.10.0  | Tracing API                                       |
| @fastify/otel                             | 1.0.3   | Fastify route and hook spans                      |
| @opentelemetry/auto-instrumentations-node | 0.84.1  | HTTP, fs, ioredis and other auto-instrumentations |
| @opentelemetry/exporter-prometheus        | 0.302.0 | Prometheus metrics export                         |
| @opentelemetry/exporter-trace-otlp-http   | 0.302.0 | OTLP trace export                                 |
| pino                                      | 10.4.0  | High-performance structured logging               |
| prom-client                               | 15.1.3  | Prometheus metrics client                         |

### Resilience

| Package | Version | Purpose         |
| ------- | ------- | --------------- |
| opossum | 10.0.0  | Circuit breaker |

---

## Frontend — Customer Product (apps/client)

### Core

| Package    | Version | Purpose                                         |
| ---------- | ------- | ----------------------------------------------- |
| next       | 16.5.2  | React framework (App Router, server components) |
| react      | 19.3.1  | UI library                                      |
| react-dom  | 19.3.1  | DOM rendering                                   |
| typescript | 6.0.3   | Language                                        |

### Data Fetching & State

| Package                        | Version | Purpose                                               |
| ------------------------------ | ------- | ----------------------------------------------------- |
| @tanstack/react-query          | 5.108.7 | Server state management (caching, background refetch) |
| @tanstack/react-query-devtools | 5.108.7 | DevTools for debugging queries                        |
| zustand                        | 5.1.0   | Client state (notifications store)                    |

### UI Components

| Package                  | Version | Purpose                                   |
| ------------------------ | ------- | ----------------------------------------- |
| tailwindcss              | 4.3.5   | Utility CSS framework                     |
| lucide-react             | 1.89.0  | Icon library                              |
| radix-ui                 | 1.8.4   | Accessible component primitives           |
| class-variance-authority | 0.7.1   | Component variant management              |
| recharts                 | 3.11.3  | Data visualization (analytics dashboards) |
| @emoji-mart/react        | 1.1.1   | Emoji picker                              |
| fuse.js                  | 7.5.0   | Client-side fuzzy search                  |

### Rich Text Editor

| Package                           | Version | Purpose                    |
| --------------------------------- | ------- | -------------------------- |
| @tiptap/core                      | 3.35.2  | Rich text editor framework |
| @tiptap/react                     | 3.35.2  | React integration          |
| @tiptap/pm                        | 3.35.2  | ProseMirror wrapper        |
| @tiptap/starter-kit               | 3.35.2  | Basic editor features      |
| @tiptap/extension-character-count | 3.35.2  | Character counting         |
| @tiptap/extension-color           | 3.35.2  | Text color                 |
| @tiptap/extension-highlight       | 3.35.2  | Text highlighting          |
| @tiptap/extension-link            | 3.35.2  | Link handling              |
| @tiptap/extension-placeholder     | 3.35.2  | Placeholder text           |
| @tiptap/extension-text-style      | 3.35.2  | Text styling               |
| @tiptap/extension-typography      | 3.35.2  | Smart typography           |

### Utilities

| Package   | Version | Purpose                                                                                                  |
| --------- | ------- | -------------------------------------------------------------------------------------------------------- |
| date-fns  | 4.4.0   | Date manipulation                                                                                        |
| cronstrue | 3.66.0  | Human-readable cron expressions                                                                          |
| csv-parse | 7.0.3   | CSV parsing (bulk upload): the browser build here, the Node build in `@core/bulk-scheduling` for the API |

---

## Frontend — Owner Portal (apps/admin)

Same core stack as apps/client (Next.js 16.5.2, React 19.3.1, Tailwind, Recharts), without the utilities listed under the customer product: this portal declares no `date-fns` (`apps/admin/package.json`, read on 2026-12-05). 25 pages (counted on 2026-12-05 with `fd page.tsx apps/admin/app`) focused on platform administration: accounts, subscriptions, pricing, security, compliance, audit logs, the outbox's dead letters, executive dashboard.

---

## Background Workers (apps/workers)

6 active workers processing 14 queues:

| Worker                | Queue(s)                             | Concurrency | Schedule                  |
| --------------------- | ------------------------------------ | ----------- | ------------------------- |
| publishWorker         | PUBLISH                              | 5           | On-demand                 |
| analyticsIngestWorker | ANALYTICS_AGGREGATION                | 5           | Every 6 hours             |
| inboxSyncWorker       | INBOX_SYNC                           | 5           | Every 30 minutes          |
| repurposeWorker       | DETECT_REPURPOSE, GENERATE_REPURPOSE | 3/2         | After analytics ingestion |
| inboxTriageWorker     | TRIAGE_INBOX                         | 5           | After message ingestion   |
| trendRadarWorker      | TREND_RADAR                          | 3           | Every 2 hours             |

---

## Social Platform Adapters (packages/providers)

Each platform is a separate workspace package implementing `IProviderAdapter` from `packages/ports`. Adding platform 11 requires a new package — zero changes to core business logic.

| Platform    | SDK/Library                                                                                 | Capabilities                                 |
| ----------- | ------------------------------------------------------------------------------------------- | -------------------------------------------- |
| X (Twitter) | twitter-api-v2 1.31.0                                                                       | Publish, analytics, inbox, threads           |
| Instagram   | Direct API (fetch)                                                                          | Publish, stories, analytics, inbox, carousel |
| Facebook    | Direct API (fetch)                                                                          | Publish, analytics, inbox                    |
| YouTube     | @googleapis/youtube 40.1.1, @googleapis/youtubeanalytics 11.0.1, google-auth-library 11.4.0 | Publish, analytics                           |
| LinkedIn    | Direct API (fetch)                                                                          | Publish, analytics, inbox                    |
| Pinterest   | Direct API (fetch)                                                                          | Publish, analytics                           |
| Snapchat    | Direct API (fetch)                                                                          | Publish, analytics                           |
| Telegram    | Direct API (fetch)                                                                          | Publish, inbox                               |
| Bluesky     | @atproto/api 0.33.3                                                                         | Publish, mention search                      |

---

## Shared Packages

### packages/ports

Technology-free interface definitions. No runtime dependencies.

Defined ports: `IProviderAdapter`, `IPaymentAdapter`, `IEmailAdapter`, `IStorageAdapter`, `IQueuePort`, `ICachePort`

### packages/shared

Dependencies: date-fns 4.4.0, handlebars 4.7.10

Contains: Result types (`ok()`, `err()`), domain event definitions, CQRS primitives, saga types, shared enums, provider configuration.

### packages/ui

Shared React components: Button, Dialog, Input, Label, Textarea, Tabs, Badge, Alert, Toast, Tooltip, Progress, Select, Switch, Slider, Checkbox, ScrollArea, Separator, Card, DropdownMenu, Avatar. Also includes the content editor `ContentEditorCore`, a plain-text editor with a character count against the limits of the selected networks, which the client's post editor wraps, and the emoji picker; the rich-text TipTap editor is the client's own (`apps/client/components/templates/TipTapEditor.tsx`).

Built with: radix-ui 1.8.4, class-variance-authority 0.7.1, clsx 2.1.1, tailwind-merge 3.7.3.

---

## Testing

### Stack

| Package                   | Version | Purpose                              |
| ------------------------- | ------- | ------------------------------------ |
| vitest                    | 5.1.2   | Test runner (Vite-based, native ESM) |
| @vitest/coverage-v8       | 5.1.2   | Coverage provider                    |
| @testing-library/react    | 16.3.3  | Component testing                    |
| @testing-library/dom      | 10.4.2  | DOM utilities                        |
| @testing-library/jest-dom | 8.0.0   | Custom matchers                      |
| jsdom                     | 31.0.1  | Browser environment simulation       |
| @playwright/test          | 1.65.2  | E2E testing                          |
| @faker-js/faker           | 10.6.0  | Test data generation                 |
| fast-check                | 4.11.0  | Property-based testing               |
| yaml                      | 2.9.1   | Workflow parsing in the reach engine |

Component stories run on the Storybook 11.0.3 family (since 2026-12-15; the 11 line since 2026-12-09), unpatched since 2026-10-21: 10.6.3 and later carry Storybook's fix for next 16.4, which `@storybook/nextjs-vite` 10.6.1 needed as a patch ([ADR-0037](ADR-0037-storybook-nextjs-vite-patch-for-next-16-4.md)). No dependency is patched today. Every patched dependency has a record in `scripts/testing/patched-dependencies.json`, which `scripts/testing/patched-dependencies-gate.mjs` holds consistent with `pnpm-workspace.yaml` (fitness #48) and checks against the registry every 6 hours.

### Update cadence

How a dependency moves, since 2026-10-14 ([ADR-0036](ADR-0036-dependency-update-cadence.md)):

| Event                  | When it moves                                                                                                                                                                                                                     | Gate                                                                                                                                                                                                                                               |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A security advisory    | Immediately: a floor at the minimal patched version, inside the 7-day buffer if it must                                                                                                                                           | `pnpm audit`; the CVE-floor rows of `docs/security/DEPENDENCY_AUDIT_RECORD.md`                                                                                                                                                                     |
| Any other bump         | In the weekly window: every Tuesday or Wednesday, in UTC, grouped by family; each window leaves one row under `scripts/testing/dependency-window-history/`, written by `node scripts/testing/dependency-window-gate.mjs --record` | each unit certified as before; `pnpm check:dependency-window` (fitness #59), red from Thursday 00:00 UTC on a week with a due lag and no row, and on a lag at its last window that the newest row leaves with no open pull request and no hold row |
| A lag of the toolchain | Reported for 30 days after its oldest unmet release matures (37 after it is published); past that it needs a hold row                                                                                                             | `scripts/testing/holds-gate.mjs`, in the `Dependency Consistency` CI job                                                                                                                                                                           |
| A patched dependency   | As soon as the release named by its record's `resolvedBy` is published, in one change that deletes the patch                                                                                                                      | `scripts/testing/patched-dependencies-gate.mjs`: `--check` (fitness #48), `--resolution` every 6 hours                                                                                                                                             |

Dependabot proposes the bumps: its three entries wait seven days for a release (`cooldown: default-days: 7` in `.github/dependabot.yml`), the maturity buffer the holds gate measures. For the `docker` entry it applies the cooldown only where the registry gives it a publication date, Docker Hub: the `node` build image waits, and the distroless runtime image on `gcr.io` does not (the plan row DEPENDABOT-SKIPS-THE-COOLDOWN-FOR-THE-RUNTIME-IMAGE). It opens no security update for Docker, so a base image that carries a fix that cannot wait is pinned by hand ([base-images.md](../deployment/base-images.md), "How to extend", item 2). Its security updates are on for the repository's npm and GitHub Actions dependencies since 2026-12-04; a cooldown applies to version updates only, so a security update never waits for one.

Before a pending pull request is started or resumed, `pnpm check:red` (`scripts/testing/red-check.mjs`) is run on a checkout of `main`: it runs the five gates a tree nobody changes can still turn red, because an advisory, a release or the calendar moves (the audit, the holds gate, the maturity watchlist, `pnpm dedupe --check` on an empty metadata cache, and `pnpm check:dependency-window`), prints one line each, `<gate><TAB><GREEN|RED|UNMEASURED><TAB><detail>`, and exits 0 when all are green, 1 when one is red and 3 when none is red and one could not be measured. A red that no change of ours caused is taken first, in a change of its own. The same run writes `.claude/state/dependency-window.json` under the main checkout, which the turn-start hook reads into one line: the last window, the oldest lag no hold row names with its days in the budget, the held count, Dependabot's open pull requests and the red gates, marked stale when the measurement is more than a day old. `.github/workflows/clock-gates.yml` runs the same command four times a day with `--remind`, keeping one issue per red gate under the label `clock-gate-red`; `node scripts/testing/red-check.mjs --gate <name>` runs one of the five alone, as the static battery reads `dedupe`.

A pass that moves a package the portals' build uses (`pnpm why <name> --filter @apps/admin --filter @apps/client` prints a path to it) compares what both portals emit at its base and at its tip before its battery, in one worktree, because a build embeds values that depend on where its tree lives ([ADR-0036](ADR-0036-dependency-update-cadence.md) §"Amendment of 2026-12-15"). The commands, in order: with the pass committed and the tree clean, `node scripts/testing/portal-build-compare.mjs --record <tip-a>`, then `--record <tip-b>`, then `--compare <tip-a> <tip-b>`; then the base checked out in the same worktree, `pnpm install --frozen-lockfile` and `--record <base>`; then `--compare <base> <tip-a>`; then the tip checked out again and `pnpm install --frozen-lockfile`. Each record directory is an absolute path outside the checkout, absent or empty; the command checks its own checkout and no other working tree of the repository. `--record` builds both portals with the command and the four dummy variables of the `size-limit` job of `.github/workflows/audit.yml`, plus `--force`, passes the build no other value of the caller's environment but `PATH` and `HOME`, so neither `NODE_OPTIONS` nor `CI` reaches it, refuses before it builds when a portal holds `.env`, `.env.production`, `.env.local` or `.env.production.local`, which Next would load into the build and git ignores, and keeps every file of each portal's `.next/static` with that job's size-limit figures; `.next/server` is not compared. `--compare` exits 0 when every file of both portals has the same path and bytes and every figure is equal, the directory Next names after each build's id read as one: there is nothing to read. It exits 1 when a file differs in identifiers only, changed, was added or was removed, or when a figure moved, one line per file with its names and lengths. The identifiers are four, each masked only where one record holds the value and the other does not, and each renamed the same way in every file of a portal: the debug id Sentry injects, the names of the emitted files, the record's own commit where Sentry is given it as its release, and Turbopack's module ids, read from each script's syntax. A file renamed because its content changed is named removed and its successor added. Between the two records of the tip, exit 1 means the build is not repeatable and a comparison with the base is worthless; between base and tip, the reader reads each file named and says in the pull request what changed and why, before the battery runs. Either mode exits 2 when it cannot measure or the usage is wrong, such as `--record` on a tree with an uncommitted change or after a build that failed, and `--compare` on records made at two paths or a record with no `meta.json`: the step is done only when a run measures.

`node scripts/testing/holds-gate.mjs --json <path>` also writes the holds gate's measurement as one JSON document at `<path>`, for a program that needs it without parsing the printed lines: every population package it measured with its state, and for each lag the instant its oldest unmet release matured, the whole days since then and the `Package` cell of the hold row that covers it, a lag inside the budget included. Its `complete` is `false` when a population entry was refused rather than measured, such as a package whose registry document cannot be read, and that entry is absent from the document; it is also `false` when a lag cannot be dated or the hold row of a lag inside the budget cannot be looked up. The document is written whole or not at all. A run that measures nothing (no hold row, no population package, an instant that does not parse) or cannot read the record, the population, the installed listing or the outdated report writes no document and leaves `<path>` as it was, so a caller names a fresh path for each run. With the flag, the gate's stdout, stderr and exit code are what they are without it, except that a document that cannot be written is named on stderr and the run exits 1; the gate's usage line lists the flag.

### Metrics

| Metric              | Value                                  |
| ------------------- | -------------------------------------- |
| Test files          | 351                                    |
| Total tests         | 7,159                                  |
| Test failures       | 0                                      |
| Coverage thresholds | Lines 55%, Functions 55%, Branches 45% |

### Strategy

**Unit tests** (majority): In-memory repositories, mocked adapters. Every use case tested independently.

**Component tests**: React Testing Library for security-critical UI (role-based visibility in TeamMemberRow).

**E2E tests**: Playwright for auth flows and critical user journeys.

**Architecture boundary tests**: 7 grep-based CI fitness functions ensuring no layer violations.

---

## Code Quality

| Tool                             | Version | Purpose                                                     |
| -------------------------------- | ------- | ----------------------------------------------------------- |
| eslint                           | 9.39.5  | Static analysis (flat config, v9)                           |
| eslint-plugin-jsdoc              | 65.7.5  | JSDoc rules for the touched-files gate (`pnpm check:jsdoc`) |
| @typescript-eslint/parser        | 8.75.0  | TypeScript parser for ESLint                                |
| @typescript-eslint/eslint-plugin | 8.75.0  | TypeScript lint rules; moves with the parser as one pair    |
| prettier                         | 3.10.2  | Code formatting                                             |
| husky                            | 9.1.7   | Git hooks                                                   |
| lint-staged                      | 17.7.0  | Pre-commit staged file linting                              |
| knip                             | 6.52.0  | Dead code detection                                         |
| dependency-cruiser               | 18.9.1  | Architecture rules and circular dependency detection        |
| jscpd                            | 5.4.3   | Copy-paste detection                                        |
| syncpack                         | 15.5.0  | Single-version and literal-range gate (`syncpack lint`)     |

### Standards

- Strict TypeScript (`strict: true`, `exactOptionalPropertyTypes: true`, `noUncheckedIndexedAccess: true`)
- Zero `any` in production code
- All use cases return `Result<T, E>` — no unhandled exceptions
- Exact version pinning — no `^` or `~` in any package.json
- Architecture boundaries enforced by CI fitness functions

---

## DevOps / Infrastructure

### Docker Compose Services

| Service    | Image                       | Port       | Purpose                                                           |
| ---------- | --------------------------- | ---------- | ----------------------------------------------------------------- |
| PostgreSQL | pgvector/pgvector:pg16      | 5432       | Primary database                                                  |
| Redis      | redis:7                     | 6379       | BullMQ queues + cache                                             |
| Grafana    | grafana/grafana:11.2.2      | 3001       | Metrics dashboards                                                |
| Prometheus | prom/prometheus:v2.48.1     | 9090       | Metrics collection                                                |
| Jaeger     | jaegertracing/jaeger:latest | 16686      | Distributed tracing                                               |
| MinIO      | minio/minio:latest          | 9000, 9001 | S3-compatible media storage (API, console)                        |
| MinIO init | minio/mc:latest             | —          | Creates the `omni-post-media` bucket once MinIO is up, then exits |

In CI, the `Platform Start` job pulls the PostgreSQL and Redis images above before
Compose starts them, and every job that runs its own PostgreSQL and Redis pulls
its images too, all through `scripts/ci/pull-image.mjs`: `mirror.gcr.io` first,
Docker Hub when the mirror cannot answer.

### GitHub Actions Workflows (14)

1. **ci.yml** — Main CI: lint, test, build, security, provider tests, frontend tests
2. **security-testing.yml** — SAST (CodeQL), DAST, dependency scanning (daily at 2 AM UTC)
3. **performance.yml** — Performance testing: one k6 load-test job (`k6-load`), one scenario per run, on dispatch only, because its scenarios call `/api/...` routes the API does not register
4. **nightly.yml** — Nightly builds
5. **production-ci.yml** — Production deployment checks
6. **cleanup.yml** — Cleanup tasks
7. **audit.yml** — Pre-merge audit toolkit: one job per tool on every push and PR, SARIF to Code Scanning where supported (also daily at 3 AM UTC)
8. **fitness.yml** — Architectural fitness functions: the greps whose blocks are in docs/development/FITNESS_FUNCTIONS.md, listed in its inventory
9. **chaos.yml** — Saga and outbox chaos scenarios, nightly (3:30 AM UTC), through the same test runner CI uses
10. **cache-divergence.yml** — Daily probe for a Turborepo cache hit that replays artifacts not built from the commit (4:17 AM UTC)
11. **maturity-reminder.yml** — Keeps one issue per maturity watchlist review under the label `maturity-review`, which belongs to it: at every firing (1:17 PM, 5:17 PM and 9:17 PM UTC), a day with nothing due included, it lists every issue of the label, opens the issue of each review due that day with a marker that names the review or comments on it while it stays open, carries a review still unrecorded after its day over daily on the same issue, reopening it when it was closed on an earlier day, writes the marker into an issue that bears a review's title and carries none, retitles the issue of a retitled review, closes an issue it opened that no review of the list names, and leaves alone every issue of the label it did not open
12. **patched-dependencies.yml** — Every 6 hours (and on demand), reads the registry for each patched dependency and fails when the release that resolves one is published, opening one issue for that patch (label `patched-dependency`), commenting on it once a day while it stays open, and reopening it if it is closed while the patch stands. A registry document, the records file or a GitHub call it cannot read is retried, three attempts 30 s then 60 s apart, and then fails the run under its own title, never as a resolvable patch
13. **error-sites-stall.yml** — Once a day (7:23 AM UTC), reads the errors/ entries of `eslint-suppressions.json` and the dates of their history rows and, when the list of existing error sites is above zero and no row was added in the last 14 days, opens one issue (label `error-sites-stalled`), comments on it once a day while it stays open, and fails the run; the other half of the same gate is fitness #57
14. **clock-gates.yml** — Four times a day (4:37 AM, 10:37 AM, 4:37 PM and 10:37 PM UTC), runs `node scripts/testing/red-check.mjs --remind`, the five gates the clock can turn red (the audit, the holds gate, the maturity watchlist, `pnpm dedupe --check` and fitness #59), keeps one issue per red gate under the label `clock-gate-red` and closes it on the first run that finds the gate green; a gate it could not measure is retried, three attempts 30 s then 60 s apart, and then fails the run under its own title, never as a red gate

### Required External Services

| Service          | Used By       | Purpose                       |
| ---------------- | ------------- | ----------------------------- |
| PostgreSQL       | API           | Primary database              |
| Redis            | API + Workers | BullMQ queues + cache         |
| S3-compatible    | API           | Media storage                 |
| Resend           | API           | Transactional email           |
| Stripe or Paddle | API           | Payment processing            |
| OpenAI           | API           | AI content generation (GPT-4) |
| Google Gemini    | API           | AI fallback provider          |
| Perplexity       | API           | Web-aware AI predictions      |

### Social Platform Registrations Required

X Developer Portal, Meta (Instagram + Facebook), Google (YouTube), LinkedIn Developer, Pinterest Developers, Snapchat for Business, Telegram Bot API, Bluesky AT Protocol.

---

## Architecture Decision Records

### Why Hexagonal Architecture?

10 provider adapters, each with different APIs. Hexagonal means swapping, adding, or removing a provider requires no changes to business logic. The Post aggregate does not know if it is publishing to X or Bluesky. Adding platform 11 requires approximately 200 lines in a new adapter package.

### Why CQRS?

Read models optimized independently of write models. Analytics queries do not go through the same path as publishing commands. Each can be scaled independently. Queries bypass the domain layer and return DTOs directly.

### Why BullMQ over simpler alternatives?

Publishing a post to 10 platforms simultaneously, with retries, dead letter queues, and rate limiting per provider, requires enterprise queue infrastructure. Cron jobs would fail silently. BullMQ provides Redis-backed reliability with native TypeScript support.

### Why separate CustomerUser from AdminUser?

The platform owner and customers are different user types with different permissions, different data access, and different security requirements. Separate JWT secrets, separate middleware, separate session cookies. A customer token cannot access admin routes by design.

### Why provider+account pricing instead of seats?

Users do not buy seats — they buy access to platforms. Aligning pricing with value delivered, not headcount. A 50-person agency with 1 social account pays the same as a 2-person team with 1 account. Volume discounts reward growth.

### Why 98 Prisma models?

Post publication across 10 providers with approvals, campaigns, recurring schedules, analytics ingestion, inbox sync, AI enrichment, billing, referrals, and autonomous features is not a simple CRUD app. The domain models reflect actual business complexity. The tradeoff: higher initial ceremony, lower long-term coupling.

---

## Development Setup

### Prerequisites

- Node.js 26
- pnpm 12.6.0+
- Docker (for PostgreSQL + Redis)

### Quick Start

```bash
git clone <repo>
cd omnipost
pnpm install
cp apps/api/.env.example apps/api/.env
# Fill in required environment variables
docker-compose up -d
pnpm db:migrate
pnpm db:seed
pnpm dev
```

### Application Ports

| App        | Port  |
| ---------- | ----- |
| API        | 3000  |
| Admin      | 3100  |
| Client     | 3200  |
| Grafana    | 3001  |
| Prometheus | 9090  |
| Jaeger     | 16686 |
