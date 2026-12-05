---
feature: outbox-dead-letter
owner: Maintainer
status: partial
verified:
  sha: 44b528e37c89e15a4b5461e7f1e9cfa16a14b83e
  date: 2026-12-05
  by: Maintainer
paths:
  - apps/admin/components/outbox/
  - apps/admin/hooks/api/useOutboxDeadLetter/
  - apps/api/src/outbox/outboxAdminRoutes.ts
covers:
  - List the outbox events that exhausted their retries
  - Send a dead-lettered outbox event back to the outbox
  - Mark a dead-lettered outbox event resolved without sending it again
legal:
  - register:4
  - register:5
  - register:8
  - personal-data:resolvedBy
---

# The outbox dead-letter page

## What it does for the user

The platform tells some of its parts that something happened through outbox events: a post changed (for the customers' integrations), a social message arrived (for its triage), a row of a bulk-scheduling import was confirmed (for its scheduling). An event that fails five delivery attempts is set aside. An administrator opens **Outbox** in the Operations group of the Admin portal's menu and sees those events: when each was written, when it was set aside, its type, the record it concerns and the text of its last failure. For each one the administrator sends it back to the outbox, so the platform tries to deliver it again, or marks it resolved, so it leaves the list and is never sent. An administrator whose role holds `system:monitor` sees the list; the Retry and Resolve buttons are shown only to one whose role also holds `system:configure`, and an administrator whose role does not hold `system:monitor` sees an access-denied screen, one that holds `system:configure` alone included, because the page shows that screen when the server refuses the list. Customer users never reach the page. `SUPER_ADMIN` holds every permission; as the development seed writes the roles, `ADMIN` holds `system:monitor` and not `system:configure`, so it sees the list and no buttons, and `SUPPORT` holds neither (the plan row SEEDED-ADMIN-CANNOT-RETRY-OR-RESOLVE-OUTBOX-DEAD-LETTERS holds the question put to the Maintainer on whether `ADMIN` should hold `system:configure`).

## How it works end to end

### 1. Where an entry comes from

A use case writes a domain event into the `OutboxEvent` table in the same transaction as the change it records. `OutboxRelay` (`apps/api/src/infrastructure/outbox/OutboxRelay.ts`) runs inside each API process as the background task `outbox-relay`, once a second, started at boot in `apps/api/src/index.ts`. On each tick `OutboxClaimService.claim` (`apps/api/src/infrastructure/outbox/OutboxClaimService.ts`) takes up to 100 rows that are unpublished, below their `maxRetries`, due by `nextRetryAt` and held by no live claim, oldest `occurredAt` first, and the relay hands each one to the in-memory event dispatcher, which runs every handler registered for its type at once. Three handlers are registered, in `apps/api/src/index.ts`:

| Event type                                                                                                                                                                                        | Handler                                                              | What it does                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `PostCreated`, `PostContentUpdated`, `PostScheduled`, `PostUnscheduled`, `PostPublished`, `PostPublishingFailed`, `PostCancelled`, `PostMediaAdded`, `PostMediaRemoved`, `PostSubmittedForReview` | `IntegrationEventDeliveryHandler` (`apps/api/src/integrations/`)     | Delivers the event to the account's active integration subscriptions              |
| `SocialMessageReceived`                                                                                                                                                                           | `TriageDispatchEventHandler` (`apps/api/src/inbox/handlers/`)        | Enqueues a `triage-inbox` job, deduplicated by the key `triage-<messageId>`       |
| `BulkScheduleRowConfirmed`                                                                                                                                                                        | `BulkScheduleDispatchEventHandler` (`apps/api/src/bulk-scheduling/`) | Enqueues a `bulk-schedule` job, deduplicated by the key `bulk-<batchId>-<itemId>` |

An event of any other type has no handler: its dispatch succeeds at once and it is marked published. When the dispatch and the published mark both succeed, `markPublished` sets `publishedAt`. When either throws, the attempt has failed: after the first four failures `releaseForRetry` stores the new count and a `nextRetryAt` from `OutboxBackoff` (a random wait of up to 2, 4, 8 and then 16 seconds); at the fifth, `archiveToDeadLetter` writes one `OutboxDeadLetter` row and sets the outbox row's `publishedAt`, in one transaction. That method is the only writer of new rows. Two API instances that both exhaust the same event after a lease expiry meet the unique `originalEventId`, and the loser skips it, so an outbox row has one entry at most.

An entry's columns (`OutboxDeadLetter` in `infra/prisma/schema.prisma`):

| Column                                      | What it holds                                                                                                                                                                                                   |
| ------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                                        | The entry's own id, the one the page's actions send                                                                                                                                                             |
| `originalEventId`                           | The id of the `OutboxEvent` row; the handlers' log lines call it `eventId`                                                                                                                                      |
| `eventType`, `aggregateType`, `aggregateId` | Copied from the event: its type, the kind of record and that record's id (a post, a social message or a bulk-scheduling item)                                                                                   |
| `payload`                                   | The event's data, copied whole; neither the page nor the list request shows it                                                                                                                                  |
| `failureReason`                             | The `message` of the error the fifth attempt threw, or `Max retries exhausted` when what was thrown is no `Error`; the earlier attempts' errors are not kept                                                    |
| `retryCount`                                | The failed attempts when the event was set aside: 5 with the relay's settings                                                                                                                                   |
| `firstFailedAt`                             | Despite its name, the outbox row's `createdAt`: when the event was written to the outbox, not when it first failed. The first attempt normally runs within a second of that, and later when the relay is behind |
| `archivedAt`                                | When the entry was written, at the fifth failure                                                                                                                                                                |
| `resolvedAt`, `resolvedBy`                  | Empty until an administrator retries or resolves the entry; then the moment and the administrator's `AdminUser` id (`system` when the request carries no user)                                                  |

### 2. The page

- **The menu entry** is in `SidebarNav.tsx` (`apps/admin/components/shared/`), group Operations, between Logs and Maintenance. Every administrator sees it, whatever the role's permissions; the page's own request decides what the administrator gets. The dashboard's quick action titled "System Logs" leads to the Logs page, not to this one. The portal's help page has an Outbox section that says what an entry is and what the retry and the resolve do (`help.outbox` in the catalogs of `apps/admin/messages/`).
- **The page**, `page.tsx` in `apps/admin/app/[locale]/(dashboard)/outbox/`, reads one page of 20 entries through `useOutboxDeadLetter` (`apps/admin/hooks/api/useOutboxDeadLetter/`), kept fresh for 30 seconds, and hands it to `OutboxDeadLetterPanel` (`apps/admin/components/outbox/`). A list request refused with 403 shows the access-denied screen; any other failure shows its message with a Retry button that reloads the list.
- **The panel** shows the count of unresolved entries (red above zero, green at zero) and a table: First Failed and Archived as relative times in the interface's language (a dash for a date that does not parse; the exact times are only in the database), Event Type, the first 12 characters of the Aggregate ID (the whole id on hover), the Failure Reason cut to one line (whole on hover), Retries, and, for a viewer who holds `system:configure`, the two actions. Page controls appear once there are more than 20 entries. Its texts are the `outbox` namespace of `apps/admin/messages/en.json` and `es.json`.
- **The actions.** Retry (an icon button) and Resolve are rendered only for a viewer who holds `system:configure` (`SUPER_ADMIN` always does); the others see the list with an empty last column. They act at once, with no confirmation. While a retry is in flight every Retry button is disabled, and the same holds for Resolve. On success the list reloads and the entry is gone; no message says so. On failure a toast reads "Action failed" with "Retry failed" or "Resolve failed", whatever the API answered, and the list is not reloaded.
- Every call goes through the portal's backend proxy (`apps/admin/app/api/backend/[...path]/route.ts`), which adds the administrator's access token and CSRF token and relays the client's address.

### 3. The API

`outboxAdminRoutes` (`apps/api/src/outbox/outboxAdminRoutes.ts`) is registered with no prefix in `apps/api/src/index.ts`. Each route runs `requireAdminAuth`, then `requirePermission`: `SYSTEM_MONITOR` for the list, `SYSTEM_CONFIGURE` for the retry and the resolve (`apps/api/src/outbox/outboxAdminRoutes.ts:54-55`); the admin CSRF hook of `apps/api/src/security/csrfMiddleware.ts` refuses a `POST` that carries no `X-CSRF-Token` header and, on these routes, does not compare the header's value with the session's (ADMIN-CSRF-CHECK-SKIPS-EVERY-GUARDED-ROUTE in the plan). The handlers take the Prisma client from the container and write the tables themselves: no use case or port stands between them and the database. None of them writes an `AuditLog` row or a log line of its own.

| Route                                        | Reads                                                                          | Writes                                                                                                                                                                                                                         | Answers                                                                                                                                                                                                                                             |
| -------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /admin/outbox/dead-letter?page=&limit=` | The unresolved entries, most recent `archivedAt` first, and how many there are | Nothing                                                                                                                                                                                                                        | `{ ok: true, data: { items, total, page, limit } }`; `limit` defaults to 50 and is capped at 100; each item holds seven fields, `id`, `eventType`, `aggregateId`, `failureReason`, `retryCount`, `firstFailedAt` and `archivedAt`, and no `payload` |
| `POST /admin/outbox/dead-letter/:id/retry`   | The entry by `id`                                                              | In one transaction: a new `OutboxEvent` with the entry's type, aggregate and payload, `version` 1, `occurredAt` and `nextRetryAt` set to now, `retryCount` 0 and `maxRetries` 5; and the entry's `resolvedAt` and `resolvedBy` | `{ ok: true }`; 404 `{ "error": "NOT_FOUND" }` when no entry has the id                                                                                                                                                                             |
| `POST /admin/outbox/dead-letter/:id/resolve` | The entry by `id`                                                              | The entry's `resolvedAt` and `resolvedBy`                                                                                                                                                                                      | `{ ok: true }`; 404 as above                                                                                                                                                                                                                        |

Neither action checks `resolvedAt` before it writes: an entry retried twice re-enters the outbox twice, and a second action overwrites the first one's `resolvedAt` and `resolvedBy`. Before a handler runs, a request can be refused with 401 and the token's state as its code (`INVALID_TOKEN` or `TOKEN_EXPIRED`, for instance), 403 `PERMISSION_DENIED`, or, on a `POST` with no CSRF header, 403 `CSRF_MISSING`. A failure the handler raises, such as a database error, is answered by the global error handler with the error body of ADR-0047, which carries the correlation id; the page shows none of these bodies.

### 4. What a retry does

1. The entry leaves the list and the count drops by one. Nothing links the new outbox row to the entry but its `eventType` and `aggregateId` and a `createdAt` within a moment of the entry's `resolvedAt`.
2. Within about a second the relay claims the new row, behind any older unpublished event, and dispatches it as section 1 describes. Its consumers see `occurredAt` as the moment of the retry and `version` 1: the entry kept neither the original occurrence time nor the version.
3. **Delivered:** the outbox row gets `publishedAt` and the consumer's work follows: a `triage-inbox` or `bulk-schedule` job, or the deliveries to the integration subscriptions. The page shows none of it; the queries below do. `OutboxCleaner` deletes the outbox row seven days after its creation.
4. **Failed again:** five more attempts, after random waits of up to 2, 4, 8 and 16 seconds, so a new entry normally appears within a minute, with a new `id`, the new outbox row's id as `originalEventId` and the moment of the retry as First Failed. A retry before the cause is fixed repeats the cycle.

### 5. What a resolve does

The entry leaves the list and stays in the table with its `resolvedAt` and `resolvedBy`; its event is never sent. The outbox row it came from is already marked published, and `OutboxCleaner` deletes it seven days after its creation.

### 6. The other reader of the table

- **The bulk-scheduling reconciliation.** `BulkScheduleReconciliationService` (`apps/api/src/bulk-scheduling/`) reads, every 60 seconds, up to 50 unresolved entries whose `aggregateType` is `BulkScheduleItem`, in no set order, and enqueues each one's `bulk-schedule` job again with its deduplication key. It never marks an entry resolved, so an entry stays in its sweep until an administrator retries or resolves it.

## Where to look when a ticket opens

**Identify the request.** The page shows no correlation id. The API logs every request through Fastify's logger, an "incoming request" line and a "request completed" line, each with `reqId` (the correlation id), and the method and URL (`/admin/outbox/dead-letter/<id>/retry`), the second with the status code; find the call by its URL and time. The routes log nothing of their own. The relay logs nothing when an attempt fails or when it sets an event aside. The handlers log their own failures at error level with `eventId`, which is the entry's `originalEventId`: "Failed to enqueue TRIAGE_INBOX job" (logger `triage-dispatch-handler`), "Failed to enqueue BULK_SCHEDULE job" (logger `bulk-schedule-dispatch-handler`) and "Integration event delivery handler failed" (logger `api`). The portal writes a failed retry or resolve to the browser console as "Mutation failed".

**Metrics.** None. No series names this page, its routes or its table. The outbox's one alert, `OutboxLagHigh` (`prometheus/alerts/outbox.yml`), would watch the relay's lag, not the dead letters, and reads the gauge `outbox_pending_events`, which no code in the tree emits.

**Admin screens.**

- **Outbox**, the page described here: the unresolved entries only. A resolved entry is visible in the database alone.
- **Logs** shows nothing of these actions: no audit row is written.

**Database.** Over the owner channel:

```sql
-- The unresolved entries, as the page lists them
SELECT id, "originalEventId", "eventType", "aggregateType", "aggregateId",
       "failureReason", "retryCount", "firstFailedAt", "archivedAt"
FROM "OutboxDeadLetter" WHERE "resolvedAt" IS NULL ORDER BY "archivedAt" DESC;

-- Who retried or resolved an entry, and when
SELECT d."resolvedAt", d."resolvedBy", a.email
FROM "OutboxDeadLetter" d LEFT JOIN "AdminUser" a ON a.id = d."resolvedBy"
WHERE d.id = '<entry id>';

-- An account's entries, for the two event types whose payload names the account
SELECT id, "eventType", "aggregateId", "failureReason", "archivedAt", "resolvedAt"
FROM "OutboxDeadLetter" WHERE payload->>'accountId' = '<account id>' ORDER BY "archivedAt" DESC;

-- What became of a retried entry: the outbox rows written for its record, newest first
SELECT id, "createdAt", "publishedAt", "retryCount", "nextRetryAt", "claimedAt"
FROM "OutboxEvent" WHERE "eventType" = '<eventType>' AND "aggregateId" = '<aggregateId>'
ORDER BY "createdAt" DESC;

-- Whether that outbox row was set aside again
SELECT id, "failureReason", "archivedAt" FROM "OutboxDeadLetter" WHERE "originalEventId" = '<outbox row id>';
```

An outbox row with `publishedAt` set and no entry of its own was delivered; with `publishedAt` empty it is still being tried. `publishedAt` alone does not tell a delivered event from one set aside: the entry does. Once `OutboxCleaner` has deleted the outbox row, seven days after its creation, only the absence of a new entry says it was delivered. The post events' payload does not name the account: find their entries by the post's id in `aggregateId`.

**Queues and jobs.** The relay is no queue: it is the background task `outbox-relay` of each API process, and the dead-letter table is a table. The handlers feed two queues, `triage-inbox` and `bulk-schedule`; a job that fails there is a matter of that queue, not of this page. This table is not the queues `dead-letter-queue` or `bulk-schedule-dead-letter`.

**Provider side.** None: no provider adapter takes part. A failing delivery to a customer's integration endpoint does not fail the dispatch: `TriggerIntegrationEventService.fire` (`packages/core/integrations/src/`) ignores each delivery's outcome, and returns without a word when it cannot read the subscriptions.

## Known failure modes

| The ticket looks like                                                                                                 | Usually because                                                                                                                                                                                                                                                                       | Check                                                                                                                           | Fix or escalate                                                                                                                                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "The Outbox page says I have no access"                                                                               | The administrator's role lacks `system:monitor`, which the list asks for                                                                                                                                                                                                              | The administrator's role and its permissions                                                                                    | An administrator with `user:manage_roles` grants the permission through the role; it takes effect within 60 seconds. Whether a role should hold it: the Maintainer                                                                                                                              |
| "The Outbox page lists the entries but shows no Retry or Resolve button"                                              | The administrator's role holds `system:monitor` and not `system:configure`, which the retry and the resolve ask for and the page checks before it draws the buttons: the development seed's `ADMIN` role is such a role                                                               | The administrator's role and its permissions                                                                                    | An administrator with `user:manage_roles` grants `system:configure` through the role, and the buttons appear once the portal reloads the administrator's permissions. Whether the seeded `ADMIN` role should hold it: the Maintainer (SEEDED-ADMIN-CANNOT-RETRY-OR-RESOLVE-OUTBOX-DEAD-LETTERS) |
| "The Outbox page shows an error"                                                                                      | The list request failed for another reason: the API or the database did not answer                                                                                                                                                                                                    | The API's "request completed" line for `GET /admin/outbox/dead-letter` and its status                                           | Press Retry once the API answers; otherwise escalate to the Maintainer with the correlation id                                                                                                                                                                                                  |
| "Retry (or Resolve) says Action failed"                                                                               | The API refused or failed the call: the entry no longer exists (404), the CSRF check refused it (403), the permission was taken from the role after the page loaded (403), or the database failed (500). The toast never says which                                                   | The API's "request completed" line for the `POST` and its status                                                                | 404: reload the page, another administrator acted first. 403: sign out and in again, or see the first row. 500: escalate to the Maintainer with the correlation id                                                                                                                              |
| "I retried the event and it came back"                                                                                | Its cause is still there, and the new outbox row failed its five attempts too                                                                                                                                                                                                         | The new entry's `failureReason`, and the queries above by `aggregateId`                                                         | Fix the cause first (the next row), then retry; otherwise escalate to the Maintainer                                                                                                                                                                                                            |
| "The failure reason says `Failed to enqueue triage job for message ...` or `Failed to enqueue bulk schedule row ...`" | The handler could not put its job on its queue in five attempts: the reason ends in `CONNECTION_ERROR` when the queue adapter (`packages/adapters/queue-bullmq/src/queue-adapter.ts`) met a connection or timeout error, and in `VALIDATION_ERROR` for any other error of the enqueue | Whether Redis answers now; the handler's error lines in the API log                                                             | Retry the entries once Redis answers; a `VALIDATION_ERROR` while Redis answers: escalate to the Maintainer                                                                                                                                                                                      |
| "I retried and nothing happened downstream"                                                                           | The event was delivered and the consumer's job failed later, or the relay is not running in any API process                                                                                                                                                                           | `publishedAt` of the new outbox row; the `triage-inbox` or `bulk-schedule` job                                                  | A failed job is a matter of its queue. A row left unpublished: check that an API process is running; otherwise escalate to the Maintainer                                                                                                                                                       |
| "The same event went out twice"                                                                                       | The entry was retried twice: by two administrators, from a list up to 30 seconds old or open in two tabs, or by two presses at once. The API does not check that an entry is still unresolved                                                                                         | `resolvedAt` and `resolvedBy` of the entry, and the number of outbox rows for its record                                        | The triage and bulk-scheduling jobs are deduplicated by their keys; integration subscribers may receive a post event twice. Escalate to the Maintainer                                                                                                                                          |
| "The First Failed time is before the failure"                                                                         | `firstFailedAt` holds when the event was written to the outbox, not when it first failed                                                                                                                                                                                              | `firstFailedAt` and `archivedAt` in the database                                                                                | Expected; explain it                                                                                                                                                                                                                                                                            |
| "A bulk-scheduling import has rows stuck, and its entries stay listed"                                                | A `BulkScheduleRowConfirmed` entry stays in the reconciliation sweep until someone acts on it; the sweep takes up to 50 entries per minute, in no set order, so with more than 50 some may never be taken                                                                             | The item's `status` in `BulkScheduleItem` (`SELECT status, "errorMessage" FROM "BulkScheduleItem" WHERE id = '<aggregateId>';`) | An item `SCHEDULED` or `FAILED`: the entry has done its work, resolve it. An item still `PENDING`: escalate to the Maintainer with the item's id; a retry sends the same job, under the same key, that the sweep already sends                                                                  |
| "Who retried this event?"                                                                                             | No audit row is written: only the entry's `resolvedBy` and `resolvedAt` remain, and a second action overwrites them                                                                                                                                                                   | The second query above                                                                                                          | Say what the row holds; nothing else records it                                                                                                                                                                                                                                                 |
| "A customer's integration missed a post event, and the page shows none"                                               | The event never reached this table: delivery to each subscription is not watched, and a failure to read the subscriptions ends the dispatch as a success                                                                                                                              | The outbox rows for the post's id                                                                                               | Escalate to the Maintainer: this page cannot resend it                                                                                                                                                                                                                                          |

### Known limits

- The page has been shown by unit suites and a story, with data of the server's shape, and has not been run against the API with a stored entry (OUTBOX-PANEL-END-TO-END-NOT-SHOWN). A route test holds the three routes' permissions and the list's seven fields over a double of the store (`apps/api/tests/unit/outbox/outboxAdminRoutes.test.ts`), not over the database. A difference between this document and what the page does is worth a report to the Maintainer.
- The routes ask for the system permissions, `system:monitor` for the list and `system:configure` for the two actions, by the Maintainer's decision of 2026-12-04; the role the seed names `ADMIN` can list and not act, and whether it should act is an open question (SEEDED-ADMIN-CANNOT-RETRY-OR-RESOLVE-OUTBOX-DEAD-LETTERS).
- The routes open their own transaction on the Prisma client and have no port of their own (ARCH-11).
- No retry or resolve writes an audit row, and neither checks that the entry is still unresolved.
- An entry is never deleted (see Data and privacy).

## Configuration

- **The page and its routes** read no env key of their own. The portal reaches the API at `API_URL` (`apps/admin/lib/env.ts`) through its backend proxy.
- **The permissions** `system:monitor` and `system:configure` come with the administrator's role. The `SUPER_ADMIN` role holds every permission (`infra/prisma/src/adminSystemRoles.ts`); the development seed's `ADMIN` role holds `system:monitor` and not `system:configure` (`infra/prisma/seed.ts:468-489`), and its `SUPPORT` role holds neither. An administrator holding `user:manage_roles` changes a role's permissions through the routes of `apps/api/src/auth/rbacRoutes.ts`; `RbacService` keeps a role's permissions for up to 60 seconds.
- **The relay's numbers** are code, and `setupCrisisUseCases.ts` (`apps/api/src/infrastructure/container/`) changes none of them: a poll every second, 100 events per poll, five attempts, the waits of `OutboxBackoff` (a base of 1 second and a cap of 5 minutes) and a claim that lapses after 5 minutes. `OutboxCleaner` deletes published outbox rows older than seven days, every hour. No operator can change them without a release.
- **The page size** is 20 (`useOutboxDeadLetter`); the API defaults to 50 and caps at 100.
- No feature flag and no plan limit applies.

## Data and privacy

- `resolvedBy` holds the id of the administrator who acted: personal data, an identifier of an `admin-user`, in the [personal-data inventory](../legal/inventories/personal-data.generated.md). The subjects and categories are [REGISTER.md §4](../legal/REGISTER.md#4-categories-of-data-subjects) and [§5](../legal/REGISTER.md#5-categories-of-personal-data).
- `payload` is a copy of the event's data. For `SocialMessageReceived` it holds the message's author name and text, the data of a person who uses neither portal; for `PostCreated` and `PostContentUpdated`, the post's text (and title, for the first); for `BulkScheduleRowConfirmed`, the row's text, title, media addresses, tags and channels. The page never shows it, and the list request does not send it: the route selects seven columns, `payload` not among them (`apps/api/src/outbox/outboxAdminRoutes.ts:35-43`), and a test holds that the reply carries none of it; the retry reads it on the server to write the event back. The personal-data inventory has no row for `payload`.
- The table has no `accountId`: it is a global table, outside the tenant guard ([MULTI_TENANT_GUARDS.md](../security/MULTI_TENANT_GUARDS.md)), so an administrator with `system:monitor` sees every account's entries.
- Retention: none. No code deletes an entry, resolved ones included, and the [retention calendar](../compliance/RETENTION_CALENDAR.md) has no row for the table; the outbox row an entry copies is deleted seven days after its creation, so after that the entry is the only copy. Retention is owned by [REGISTER.md §8](../legal/REGISTER.md#8-retention-and-erasure).

## Related documents

- Endpoints: [API.md](../architecture/API.md) has no section for these routes; the generated route table (`apps/api/route-table.json`) lists the three paths.
- Architecture: [ARCHITECTURE_CANON.md §Event-Driven Architecture](../architecture/ARCHITECTURE_CANON.md#event-driven-architecture), and [SLO.md §Outbox](../observability/SLO.md#outbox) on the relay's at-least-once delivery and the `publishedAt` of an event set aside.
- Runbook: [alert-outbox-lag.md](../runbooks/alert-outbox-lag.md) is about the relay's lag, not this table.
- ADRs: [ADR-0033](../technical/ADR-0033-layer-boundaries-and-composition-root-injection.md) (the layers the routes' own transaction departs from) and [ADR-0047](../technical/ADR-0047-central-error-system.md) (the error body).
- Bulk scheduling and its reconciliation: [bulk-scheduling-redesign.md](../features/bulk-scheduling-redesign.md).
- Plan: OUTBOX-PANEL-END-TO-END-NOT-SHOWN, SEEDED-ADMIN-CANNOT-RETRY-OR-RESOLVE-OUTBOX-DEAD-LETTERS and ARCH-11 in [areas.md](../product/plan/areas.md).

## Verification

Last verified against main 44b528e37c89e15a4b5461e7f1e9cfa16a14b83e on 2026-12-05 by Maintainer
