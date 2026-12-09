-- The stored structure of the inbound webhook pipeline and of the Instagram analytics store
-- leaves: four tables, three enum types, three columns, and the stored rows of two permission
-- strings. The application that ships with this file neither reads nor writes any of them.
--
-- WHAT LEAVES AND WHY.
-- - "WebhookEvent", "WebhookSubscription" and "WebhookDeadLetter": the tables of the inbound
--   webhook pipeline, whose reception, processing, secret rotation and dead-letter handling are
--   not part of the application. Their rows are raw provider payloads, request headers,
--   signatures and shared secrets that no code reads. A rebuilt webhook reception brings its
--   own tables.
-- - "InstagramAnalytics": a metrics store that nothing writes or reads.
-- - "SocialMessage"."webhookEventId": the link from an inbox message to the webhook event that
--   delivered it. No caller of the inbox ingestion passes one, and its target table leaves.
-- - "Mention"."source" and the type "MentionSource": mentions come from search polling alone,
--   so the application writes 'SEARCH' on every row and nothing decides by it. A second source
--   of mentions brings the column back with its feature; no one-value type is kept meanwhile.
-- - "Mention"."channelId": no code gives a mention its channel, so the application writes NULL
--   on every row. A webhook reception that needs a mention's channel brings the column with its
--   migration.
-- - "WebhookEventType" and "WebhookProcessingStatus": used by the dropped tables alone.
-- - The rows of "RolePermission" whose permission is 'webhooks:rotate_secret' or
--   'webhook:manage': neither string is in the permission catalog, the role service ignores a
--   stored string the catalog does not hold, and the role-management detail would keep echoing
--   it. The predicate is equality on the two strings, so no other permission can match. A
--   database migrated from empty never holds such a row.
--
-- THE SIX LINTER EXCEPTIONS. squawk's `ban-drop-table` and `ban-drop-column` stay on for every
-- migration (.squawk.toml). Each `-- squawk-ignore` below covers the one statement under it, and
-- no other statement of this file trips a rule: four `ban-drop-table`, one per table, and two
-- `ban-drop-column`, one for "SocialMessage" and one for "Mention", whose two columns leave in
-- one statement. Each exception stands because its statement destroys nothing a reader or a
-- writer uses: no source, worker, seed, test helper, mock or client type of the tree that ships
-- this file reads or writes the four tables, the three columns or the three types, and the
-- generated client loses them with the schema. The development and test databases this was
-- measured on held no row in the four tables and no row in "Mention".
--
-- No index is dropped by name: a dropped table takes its indexes, its foreign keys and its
-- row-security policy with it, and a dropped column takes its unique index
-- ("SocialMessage_webhookEventId_key"). "Mention" and "SocialMessage" keep their policies and
-- every other index.
--
-- HOW THIS FILE RUNS AND HOW IT RECOVERS. Prisma Migrate wraps no migration in a transaction
-- (prisma-engines 7.10.1, schema-engine/ARCHITECTURE.md). Measured with Prisma 7.10.1 against
-- PostgreSQL 15: a file of plain statements, as this one, is sent statement by statement on one
-- connection and each commits as it ends, while a file that holds a dollar-quoted block runs
-- whole in one transaction. The file is written for the first:
-- - The two timeouts are set for the session. `SET LOCAL` outside a transaction block warns and
--   sets nothing, so it would bound no statement here. With `SET`, a drop that cannot take its
--   lock within 5 s fails instead of queueing behind a reader and stalling every request behind
--   it. The last two statements put both settings back, so no file the same run applies after
--   this one inherits them.
-- - An abort leaves the statements before it applied, and a failed ledger row. Every statement
--   can run again: each drop carries `IF EXISTS`, and the `DELETE` matches nothing the second
--   time. Recovery is `prisma migrate resolve --rolled-back 20261209000000_remove_webhook_schema`
--   and then `prisma migrate deploy`, which runs the file from its top.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file (tables, columns, types), and pg_constraint held both constraints before it.
-- - The order keeps an abort as harmless as it can be for a release that still runs on the old
--   structure. The four tables leave first: the code this file follows on the main branch touches
--   "WebhookEvent" only when it erases an account and when it counts what a hard delete would
--   destroy, and the other three nowhere. A dropped table also locks the tables its foreign keys
--   point to ("Account", "Project", "Post"), so this is where a lock timeout is most likely to
--   stop the file. The three columns of "SocialMessage" and "Mention", which the releases before
--   this file read on their inbox and mention queries, leave last.
--
-- WHEN TO APPLY IT. With every process of the previous release stopped, and before a process of
-- the release that ships this file starts. The previous release's client names the three columns
-- in its reads and writes "Mention"."source"; this release's client writes no "source", which the
-- table requires until this file has run. There is no way back: an application rolled back after
-- this file needs the columns restored by a new migration first.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

ALTER TABLE "SocialMessage" DROP CONSTRAINT IF EXISTS "SocialMessage_webhookEventId_fkey";

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "WebhookEvent";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "WebhookSubscription";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "WebhookDeadLetter";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "InstagramAnalytics";

DROP TYPE IF EXISTS "WebhookEventType";
DROP TYPE IF EXISTS "WebhookProcessingStatus";

DELETE FROM "RolePermission" WHERE "permission" IN ('webhooks:rotate_secret', 'webhook:manage');

ALTER TABLE "Mention" DROP CONSTRAINT IF EXISTS "Mention_channelId_fkey";

-- squawk-ignore ban-drop-column
ALTER TABLE "SocialMessage" DROP COLUMN IF EXISTS "webhookEventId";
-- squawk-ignore ban-drop-column
ALTER TABLE "Mention" DROP COLUMN IF EXISTS "channelId", DROP COLUMN IF EXISTS "source";

DROP TYPE IF EXISTS "MentionSource";

RESET lock_timeout;
RESET statement_timeout;
