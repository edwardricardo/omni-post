-- Four tables of templates that nothing writes or reads leave, with the three enum types only
-- they use. The application that ships with this file neither reads nor writes any of them.
--
-- WHAT LEAVES AND WHY. Each structure is listed with its reason.
-- - "TemplateCommit": a commit history of a template, with a parent commit, a branch name, a
--   message, the author as JSON and the changes. Nothing writes or reads it: a template's history
--   is "TemplateVersion", which holds the commit message, the parent version and the branch name.
-- - "TemplateCollaboration": the tenant users invited to collaborate on a template, with their
--   permissions, their role and when they were invited, accepted and last active. Nothing writes
--   or reads it: a template is reached through its project and its account.
-- - "TemplateUsageEvent": one row per view, use, compile, like or share of a template, with a
--   context and a variant. Nothing writes or reads it: the usage and analytics routes of templates
--   answer that the feature is not implemented, and they touch no table.
-- - "TemplateAnalytics": usage and performance totals of a template per period. Nothing writes or
--   reads it, for the same reason.
-- - "TemplatePermission" and "TemplateCollaboratorRole": used by "TemplateCollaboration" alone.
-- - "TemplateUsageAction": used by "TemplateUsageEvent" alone. No column of another table, view,
--   function or trigger uses any of the three types.
--
-- THE FOUR LINTER EXCEPTIONS. squawk's `ban-drop-table` stays on for every migration
-- (.squawk.toml). Each of the four ignore comments below covers the one statement under it, and
-- no other statement of this file trips a rule: squawk 2.49.0 run on this file without the four
-- comments reports those four statements alone, one `ban-drop-table` per table. Each exception
-- stands because its statement destroys nothing a reader or a writer uses: no source, worker, seed,
-- script, test helper, mock or client type of the tree that ships this file reads or writes the
-- four tables, by the model's name, by the client's accessor, by the stored name, by raw SQL or by
-- a relation loaded through "Template", and the generated client loses the four models and the
-- three enums with the schema.
--
-- No index, foreign key, constraint or policy is dropped by name: a dropped table takes its
-- primary key, its indexes (fifteen across the four, with the unique indexes on
-- ("templateId", "userId") of "TemplateCollaboration" and on ("templateId", "period", "startDate")
-- of "TemplateAnalytics"), its foreign key to "Template" and, for "TemplateCommit", its foreign key
-- to itself, and "TemplateAnalytics" takes its check constraint "TemplateAnalytics_date_range_check"
-- with it. None of the four carries an "accountId", a row-security policy or a place in the tenant
-- guard's set: their rows are scoped through their template. "Template" keeps its policy, its
-- other foreign keys and every index.
--
-- HOW THIS FILE RUNS AND HOW IT RECOVERS. Prisma Migrate wraps no migration in a transaction
-- (prisma-engines 7.10.1, schema-engine/ARCHITECTURE.md). Under Prisma 7.10.1 and PostgreSQL
-- 15, a file of plain statements, as this one, is sent statement by statement on one connection
-- and each statement commits as it ends. The file is written for that:
-- - The two timeouts are set for the session. `SET LOCAL` outside a transaction block warns and
--   sets nothing, so it would bound no statement here. With `SET`, a drop that cannot take its
--   lock within 5 s fails instead of queueing behind a reader and stalling every request behind
--   it. The last two statements put both settings back, so no file the same run applies after
--   this one inherits them.
-- - An abort leaves the statements before it applied, and a failed ledger row. Every statement
--   can run again: each drop carries `IF EXISTS`. Recovery is
--   `prisma migrate resolve --rolled-back 20261212000000_remove_unread_template_tables`
--   and then `prisma migrate deploy`, which runs the file from its top. Where the abort was a
--   lock timeout, the long readers of "Template" are drained first, or the second run meets the
--   same wait.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file (tables and types).
-- - The order keeps an abort harmless. Dropping each of the four tables removes its foreign key's
--   triggers from "Template", which takes an exclusive lock on "Template" and waits for every
--   open reader of it, so a lock timeout stops the file at a table drop. Whatever tables left
--   before the abort, the rest stay as they were, and no release reads either. The three types
--   leave after the four tables, their only users, so an abort among them leaves types that no
--   column uses.
--
-- WHEN TO APPLY IT. At any point of the rollout. Neither the previous release nor the one that
-- ships this file reads or writes the four tables or the three types: the previous release
-- names them only in its generated client and in the type re-exports of that client, so a
-- process of either release runs before and after this file alike. There is no way back: an
-- application that needs the structures again brings them back by a new migration, and their
-- rows are not restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the four tables, wherever a write outside
-- the application left them: the ids of the tenant users who collaborated on a template, with
-- their permissions, roles and invitation, acceptance and activity times, and the commit authors
-- as JSON (id, name and avatar), which are personal data; the commit messages, branches and
-- changes; the usage events with their contexts and variants; and the usage and performance
-- totals per period. The templates and their versions stay. Before the file is applied to a
-- database, an operator counts those rows on it with the query below and keeps a copy of whatever
-- an obligation requires. Where every count is zero, the file destroys no row:
--   SELECT (SELECT count(*) FROM "TemplateCollaboration") AS collaborations,
--          (SELECT count(*) FROM "TemplateCommit") AS commits,
--          (SELECT count(*) FROM "TemplateUsageEvent") AS usage_events,
--          (SELECT count(*) FROM "TemplateAnalytics") AS analytics_periods;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "TemplateCommit";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "TemplateCollaboration";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "TemplateUsageEvent";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "TemplateAnalytics";

DROP TYPE IF EXISTS "TemplatePermission";
DROP TYPE IF EXISTS "TemplateCollaboratorRole";
DROP TYPE IF EXISTS "TemplateUsageAction";

RESET lock_timeout;
RESET statement_timeout;
