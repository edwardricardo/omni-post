-- Two tables, one enum type and two columns leave: "TemplateComponentUsage", "TemplateComponent",
-- "TemplateComponentType", "MediaAsset"."usageCount" and "SocialConversation"."participantCount".
-- The application that ships with this file neither reads nor writes any of them.
--
-- WHAT LEAVES AND WHY.
-- - "TemplateComponent": a stored fragment a template could embed. No code of the application
--   writes a row, and it carries no "accountId", so a component belonged to no Organization.
-- - "TemplateComponentUsage": which template embeds which component, and in which position.
--   Nothing writes a row.
-- - "TemplateComponentType": the kind of a component. "TemplateComponent"."type" is its only
--   column.
-- - "MediaAsset"."usageCount": in how many posts an asset is used. Nothing increments it, so it
--   holds the zero it is born with. The attachments of the posts hold the answer.
-- - "SocialConversation"."participantCount": how many people take part in a conversation. Nothing
--   increments it, so it holds the one it is born with. The messages of the conversation hold the
--   answer.
-- "ReferralCode"."usageCount" is another count, which a use of the code increments. It stays.
--
-- THE LINTER EXCEPTIONS. squawk's `ban-drop-table` and `ban-drop-column` stay on for every
-- migration (.squawk.toml). Each `-- squawk-ignore` below covers the one statement under it, and
-- no other statement of this file trips a rule. They stand because the statements destroy nothing
-- a reader or a writer uses: no source, worker, seed, test helper, mock or client type of the tree
-- that ships this file reads or writes the two tables or the two columns, and the generated client
-- loses them with the schema.
--
-- No index, foreign key or policy is dropped by name: each table takes its own with it.
-- "TemplateComponentUsage" takes its foreign keys to "Template" and "TemplateComponent", so it
-- leaves first. Neither table carries a row-security policy, and neither is in the tenant guard's
-- set. No index, constraint or policy names either column.
--
-- HOW THIS FILE RUNS AND HOW IT RECOVERS. Prisma Migrate wraps no migration in a transaction: a
-- file of plain statements, as this one, is sent statement by statement on one connection and
-- each commits as it ends. The file is written for that:
-- - The two timeouts are set for the session. With `SET`, a drop that cannot take its lock within
--   5 s fails instead of queueing behind a reader and stalling every request behind it. The last
--   two statements put both settings back, so no file the same run applies after this one
--   inherits them.
-- - An abort leaves the statements before it applied, and a failed ledger row. Every statement
--   can run again: each drop carries `IF EXISTS`. Recovery is `prisma migrate resolve
--   --rolled-back 20261226120000_remove_template_components_and_unread_counters` and then
--   `prisma migrate deploy`, which runs the file from its top.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file.
-- - Dropping "TemplateComponentUsage" also locks "Template" and "TemplateComponent". Each column
--   drop locks its own table and rewrites no row.
--
-- WHEN TO APPLY IT. With every process of the previous release stopped; in a rolling deploy,
-- after the last of them has stopped. That release selects both columns on every read of a media
-- asset or a conversation and writes them on every save, so a process of it that still runs after
-- this file fails each of those. There is no way back: an application rolled back after this file
-- needs the tables, the type and the columns restored by a new migration first, and neither the
-- rows nor the values are restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the two tables and any count that is not
-- the default, wherever a write outside the application left them. Measure a deployed database
-- before the file runs, and keep a copy of whatever an obligation requires:
--   SELECT (SELECT count(*) FROM "TemplateComponent") AS components,
--          (SELECT count(*) FROM "TemplateComponentUsage") AS component_usages,
--          (SELECT count(*) FROM "MediaAsset" WHERE "usageCount" <> 0) AS counted_assets,
--          (SELECT count(*) FROM "SocialConversation" WHERE "participantCount" <> 1)
--            AS counted_conversations;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "TemplateComponentUsage";

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "TemplateComponent";

DROP TYPE IF EXISTS "TemplateComponentType";

-- squawk-ignore ban-drop-column
ALTER TABLE "MediaAsset" DROP COLUMN IF EXISTS "usageCount";

-- squawk-ignore ban-drop-column
ALTER TABLE "SocialConversation" DROP COLUMN IF EXISTS "participantCount";

RESET lock_timeout;
RESET statement_timeout;
