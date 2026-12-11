-- The stored structure of the customer API keys leaves: one table, and the stored grants of the
-- one Admin permission that rotated a key. The application that ships with this file neither
-- reads nor writes either of them.
--
-- WHAT LEAVES AND WHY. The product issues no API key to a customer: no request is authenticated
-- by a stored key, no client screen lists, creates or rotates one, and the routes that did leave
-- with the release that ships this file. Each structure is listed with its reason.
-- - "ApiKey": one row per key a customer account issued, with the key's hash, its prefix, its
--   label, its scopes, its rate limit, its dates and its rotation schedule. Nothing reads a key
--   to authenticate a request.
-- - The rows of "RolePermission" whose permission is 'apikeys:admin_rotate': the permission
--   leaves the catalog with the Admin route it guarded. The role service ignores a stored string
--   the catalog does not hold, and the role-management detail would keep echoing it. The
--   predicate is equality on one string, so no other permission can match. A role holds such a
--   row where an earlier release's seed or first-administrator command wrote the SUPER_ADMIN
--   definition, or where an administrator assigned the permission to a custom role.
--
-- THE ONE LINTER EXCEPTION. squawk's `ban-drop-table` stays on for every migration
-- (.squawk.toml). The `-- squawk-ignore` below covers the one statement under it, and no other
-- statement of this file trips a rule: squawk 2.49.0 run on this file without that comment
-- reports that statement alone. The exception stands because the statement destroys nothing a
-- reader or a writer uses: no source, worker, seed, test helper, mock or client type of the tree
-- that ships this file reads or writes "ApiKey", and the generated client loses the model with
-- the schema.
--
-- No index, foreign key or policy is dropped by name: the dropped table takes its primary key,
-- its unique index on "keyHash", its three other indexes, its foreign key to "Account" and its
-- row-security policy `tenant_isolation` with it. "Account" and "RolePermission" keep their
-- constraints and every index, and every other table keeps its policy.
--
-- HOW THIS FILE RUNS AND HOW IT RECOVERS. Prisma Migrate wraps no migration in a transaction
-- (prisma-engines 7.10.1, schema-engine/ARCHITECTURE.md). Under Prisma 7.10.1 and PostgreSQL
-- 15, a file of plain statements, as this one, is sent statement by statement on one connection
-- and each statement commits as it ends. The file is written for that:
-- - The two timeouts are set for the session. `SET LOCAL` outside a transaction block warns and
--   sets nothing, so it would bound no statement here. With `SET`, the drop that cannot take its
--   lock within 5 s fails instead of queueing behind a reader and stalling every request behind
--   it. The last two statements put both settings back, so no file the same run applies after
--   this one inherits them.
-- - An abort leaves the statements before it applied, and a failed ledger row. Every statement
--   can run again: the drop carries `IF EXISTS`, and the `DELETE` matches nothing the second
--   time. Recovery is
--   `prisma migrate resolve --rolled-back 20261211000000_remove_customer_api_key_schema` and then
--   `prisma migrate deploy`, which runs the file from its top. Where the abort was a lock timeout,
--   the long readers of "Account" are drained first, or the second run meets the same wait.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file.
-- - The order keeps an abort as harmless as it can be for a release that still runs on the old
--   structure. The table leaves first. Dropping it removes its foreign key's triggers from
--   "Account", which takes an exclusive lock on "Account" and waits for every open reader of
--   it, so this is where a lock timeout is most likely to stop the file; an abort there leaves
--   the table and every stored grant as they were. The `DELETE` follows: an abort after the drop
--   leaves grants of a permission whose only route reads a table that is gone, which the release
--   that ships this file ignores.
--
-- WHEN TO APPLY IT. With every process of the previous release stopped. That release reads and
-- writes "ApiKey" on its key routes and grants 'apikeys:admin_rotate' to the Admin rotation; the
-- release that ships this file names neither, so it runs before and after this file alike.
-- There is no way back: an application rolled back after this file needs the table restored by a
-- new migration first, and neither its rows nor the stored grants are restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of "ApiKey", where an earlier release wrote
-- them: the Argon2id hashes of the keys, their prefixes, their labels, their scopes, their rate
-- limits and dates, and their rotation schedules; and the stored grants of 'apikeys:admin_rotate',
-- which record the roles that held the permission. No key authenticates a request, so the file
-- revokes nothing outside the database and needs nothing revoked first. Before the file is applied
-- to a database, an operator counts those rows on it with the query below, run as the owner of the
-- tables: the application role sees no row of "ApiKey" while no tenant is bound, because the
-- table's row-security policy applies to it, so its count reads zero whatever the table holds. An
-- operator keeps a copy of whatever an obligation requires. Where every count is zero, the file
-- destroys no row:
--   SELECT (SELECT count(*) FROM "ApiKey") AS api_keys,
--          (SELECT count(*) FROM "ApiKey" WHERE "isActive") AS active_api_keys,
--          (SELECT count(*) FROM "RolePermission"
--            WHERE "permission" = 'apikeys:admin_rotate') AS rotate_grants;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "ApiKey";

DELETE FROM "RolePermission" WHERE "permission" = 'apikeys:admin_rotate';

RESET lock_timeout;
RESET statement_timeout;
