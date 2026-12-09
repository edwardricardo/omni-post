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
-- every other index. Prisma runs this file in one transaction, so an abort rolls all of it back
-- and leaves a failed ledger row: recovery is `migrate resolve --rolled-back`, never a bare
-- re-run (docs/architecture/schema-conventions.md, "Recovering a failed migration").

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE "SocialMessage" DROP CONSTRAINT "SocialMessage_webhookEventId_fkey";
ALTER TABLE "Mention" DROP CONSTRAINT "Mention_channelId_fkey";

-- squawk-ignore ban-drop-column
ALTER TABLE "SocialMessage" DROP COLUMN "webhookEventId";
-- squawk-ignore ban-drop-column
ALTER TABLE "Mention" DROP COLUMN "channelId", DROP COLUMN "source";

-- squawk-ignore ban-drop-table
DROP TABLE "WebhookEvent";
-- squawk-ignore ban-drop-table
DROP TABLE "WebhookSubscription";
-- squawk-ignore ban-drop-table
DROP TABLE "WebhookDeadLetter";
-- squawk-ignore ban-drop-table
DROP TABLE "InstagramAnalytics";

DROP TYPE "WebhookEventType";
DROP TYPE "WebhookProcessingStatus";
DROP TYPE "MentionSource";

DELETE FROM "RolePermission" WHERE "permission" IN ('webhooks:rotate_secret', 'webhook:manage');
