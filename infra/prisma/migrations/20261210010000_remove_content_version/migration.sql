-- The stored structure of content versions leaves: one table and one enum type. The application
-- that ships with this file neither reads nor writes either of them.
--
-- WHAT LEAVES AND WHY.
-- - "ContentVersion": numbered snapshots of a post's content, each with its diff, its
--   per-provider variants, the tenant users who created and approved it, and an optional link to
--   the content template it came from. No code of the application writes, reads or deletes a
--   row: a post is read with its contents and media alone, and its hard delete names no version.
--   A rebuilt version history brings its own table.
-- - "VersionChangeType": used by the dropped table alone; no column of another table, view,
--   function or trigger uses it.
--
-- THE LINTER EXCEPTION. squawk's `ban-drop-table` stays on for every migration (.squawk.toml).
-- The one `-- squawk-ignore` below covers the one statement under it, and no other statement of
-- this file trips a rule. It stands because its statement destroys nothing a reader or a writer
-- uses: no source, worker, seed, test helper, mock or client type of the tree that ships this
-- file reads or writes the table or the type, and the generated client loses them with the
-- schema.
--
-- No index, foreign key or policy is dropped by name: the dropped table takes its primary key,
-- its unique index on ("postId", "version"), its seven other indexes and its two foreign keys
-- ("ContentVersion_postId_fkey" to "Post", "ContentVersion_templateId_fkey" to
-- "ContentTemplate") with it. It carries no row-security policy, since its rows are scoped
-- through their post. "Post" and "ContentTemplate" keep their policies and every index.
--
-- HOW THIS FILE RUNS AND HOW IT RECOVERS. Prisma Migrate wraps no migration in a transaction
-- (prisma-engines 7.10.1, schema-engine/ARCHITECTURE.md). Measured with Prisma 7.10.1 against
-- PostgreSQL 15: a file of plain statements, as this one, is sent statement by statement on one
-- connection and each commits as it ends. The file is written for that:
-- - The two timeouts are set for the session. `SET LOCAL` outside a transaction block warns and
--   sets nothing, so it would bound no statement here. With `SET`, a drop that cannot take its
--   lock within 5 s fails instead of queueing behind a reader and stalling every request behind
--   it. The last two statements put both settings back, so no file the same run applies after
--   this one inherits them.
-- - An abort leaves the statements before it applied, and a failed ledger row. Every statement
--   can run again: each drop carries `IF EXISTS`. Recovery is
--   `prisma migrate resolve --rolled-back 20261210010000_remove_content_version` and then
--   `prisma migrate deploy`, which runs the file from its top.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file (table and type).
-- - The order keeps an abort harmless. Dropping the table also locks "Post" and
--   "ContentTemplate", which its foreign keys point to, so a transaction that holds either of
--   them stops the file at the drop, before it has changed anything. The type leaves after the
--   table, its only user, so an abort between the two leaves a type that no column uses.
--
-- WHEN TO APPLY IT. With every process of the previous release stopped; in a rolling deploy,
-- after the last of them has stopped. That release joins "ContentVersion" to every post its post
-- repository loads (by id, by project, by status, by filter, and the batch ready for publishing)
-- and deletes its rows on a single post's hard delete, so each of those fails in a process of
-- that release once this file has run. The release that ships this file names neither the table
-- nor the type, so it runs before and after this file alike. There is no way back: an
-- application rolled back after this file needs the table and the type restored by a new
-- migration first, and their rows are not restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the table, wherever a write outside the
-- application left them: snapshots of posts' content and of their per-provider variants, with
-- their diffs, metadata, analytics and feedback, and the ids of the tenant users who created and
-- approved each version. The posts, their contents and the templates stay. Measure a deployed
-- database before the file runs, and keep a copy of whatever an obligation requires:
--   SELECT count(*) AS versions,
--          count(*) FILTER (WHERE "createdBy" IS NOT NULL
--                             OR "approvedBy" IS NOT NULL) AS attributed
--   FROM "ContentVersion";

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "ContentVersion";

DROP TYPE IF EXISTS "VersionChangeType";

RESET lock_timeout;
RESET statement_timeout;
