-- Four tables and one column that nothing writes or reads leave: three Admin tables, the inbox
-- table of the outbox, and the reusable flag of the template components. The application that
-- ships with this file neither reads nor writes any of them.
--
-- WHAT LEAVES AND WHY. Each structure is listed with its reason.
-- - "AdminUserPermission": per-administrator grants of a resource and an action, with a scope,
--   conditions and an expiry. No route, service or job grants, reads or checks one: an
--   administrator's permissions are those of the role, read from "RolePermission".
-- - "AdminRoleHistory": a log of an administrator's role changes. Nothing writes or reads it.
-- - "AdminLoginAttempt": one row per Admin login attempt, with the e-mail address, the IP
--   address, the user agent, the device and the outcome. Nothing writes or reads it: the
--   throttle of Admin logins keeps its counters in Redis, and a failed login is recorded as a
--   security event.
-- - "outbox_inbox", the table of the model "OutboxInbox": the message ids a consumer had
--   processed. The outbox relay neither reads nor writes it; every consumer is idempotent.
-- - "TemplateComponent"."isReusable": a flag of each template component. No reader filters,
--   orders or selects by it, and no writer sets it. The table stays and is read.
--
-- THE FIVE LINTER EXCEPTIONS. squawk's `ban-drop-table` and `ban-drop-column` stay on for every
-- migration (.squawk.toml). Each `-- squawk-ignore` below covers the one statement under it, and
-- no other statement of this file trips a rule: squawk 2.49.0 run on this file without the five
-- comments reports those five statements alone, four `ban-drop-table`, one per table, and one
-- `ban-drop-column`, for "TemplateComponent"."isReusable". Each exception stands because its
-- statement destroys nothing a reader or a writer uses: no source, worker, seed, script, test
-- helper, mock or client type of the tree that ships this file reads or writes the four tables or
-- the column, by the model's name, by the client's accessor, by the stored name, by raw SQL or by
-- a relation loaded through "AdminUser", and the generated client loses the four models and the
-- field with the schema.
--
-- No index, foreign key or policy is dropped by name: a dropped table takes its primary key and
-- its indexes with it, and each of the three Admin tables its foreign key to "AdminUser" (none of
-- the four carries a row-security policy, and none is in the tenant guard's set); the dropped
-- column takes its index "TemplateComponent_isReusable_idx" with it. "AdminUser" and "TemplateComponent" keep every
-- other column, constraint and index.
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
--   `prisma migrate resolve --rolled-back 20261211010000_remove_unread_admin_tables_outbox_inbox_and_reusable_flag`
--   and then `prisma migrate deploy`, which runs the file from its top. Where the abort was a
--   lock timeout, the long readers of the table named in the failure are drained first, or the
--   second run meets the same wait.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file (tables, column and index).
-- - The order keeps an abort as harmless as it can be for a release that still runs on the old
--   structure. The three Admin tables leave first: dropping one removes its foreign key's
--   triggers from "AdminUser", which takes an exclusive lock on "AdminUser" and waits for every
--   open reader of it, so this is where a lock timeout is most likely to stop the file. The
--   inbox table, which references no table, follows. The column leaves last: that release
--   selects it on every read of a template component, and an abort anywhere before it leaves
--   the column and its index as they were.
--
-- WHEN TO APPLY IT. With every process of the previous release stopped. That release selects
-- "TemplateComponent"."isReusable" on every read of a template component, so a process of it
-- that still runs after this file fails each of those reads. The release that ships this file
-- names none of the four tables and not the column, so it runs before and after this file
-- alike. There is no way back: an application rolled back after this file needs the column
-- restored by a new migration first, and neither the tables' rows nor the column's values are
-- restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the four tables and the values of the
-- column, where an earlier release wrote them: the e-mail addresses, IP addresses, user agents,
-- devices and locations of Admin login attempts, which are personal data; the per-administrator
-- grants with who granted them; the administrators' role changes with who made them; the message
-- ids and consumer names of the inbox; and whether each template component was reusable. The
-- file revokes nothing outside the database: no row of the four tables grants access to anything
-- the application checks. Before the file is applied to a database, an operator counts those rows
-- and values on it with the query below and keeps a copy of whatever an obligation requires.
-- Where every count is zero, the file destroys no row and no value:
--   SELECT (SELECT count(*) FROM "AdminLoginAttempt") AS login_attempts,
--          (SELECT count(*) FROM "AdminUserPermission") AS user_permissions,
--          (SELECT count(*) FROM "AdminRoleHistory") AS role_changes,
--          (SELECT count(*) FROM "outbox_inbox") AS inbox_messages,
--          (SELECT count(*) FROM "TemplateComponent" WHERE NOT "isReusable") AS not_reusable;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "AdminUserPermission";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "AdminRoleHistory";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "AdminLoginAttempt";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "outbox_inbox";

-- squawk-ignore ban-drop-column
ALTER TABLE "TemplateComponent" DROP COLUMN IF EXISTS "isReusable";

RESET lock_timeout;
RESET statement_timeout;
