-- The stored structure of the CRM integration leaves: four tables, three enum types and one
-- column. The application that ships with this file neither reads nor writes any of them.
--
-- WHAT LEAVES AND WHY. The product offers no CRM integration: no customer connects a HubSpot or
-- Salesforce account, no contact is synced and the inbox triage matches no message to a CRM
-- contact. Every structure that integration stored leaves with it, each listed with its reason.
-- - "CrmConnection": one HubSpot or Salesforce connection per account, with the connection's
--   OAuth access and refresh tokens. No route of the application connects a CRM.
-- - "CrmSyncLog": the sync runs of a connection, which leave with it.
-- - "CrmContact": contacts synced from a CRM, holding third parties' names, e-mail addresses,
--   companies, job titles and phone numbers. Nothing syncs or reads a contact.
-- - "CrmActivity": activities meant to be logged to a CRM. Nothing writes or reads one.
-- - "CrmPlatform", "CrmActivityType" and "SyncStatus": used by the dropped tables alone; no
--   column of another table, view, function or trigger uses them.
-- - "SocialMessage"."crmContactId": the CRM contact the inbox triage matched to a message's
--   author. The triage looks no contact up, and no inbox response carries the field.
--
-- THE FIVE LINTER EXCEPTIONS. squawk's `ban-drop-table` and `ban-drop-column` stay on for every
-- migration (.squawk.toml). Each `-- squawk-ignore` below covers the one statement under it, and
-- no other statement of this file trips a rule: four `ban-drop-table`, one per table, and one
-- `ban-drop-column`, for "SocialMessage"."crmContactId". Each exception stands because its
-- statement destroys nothing a reader or a writer uses: no source, worker, seed, test helper, mock
-- or client type of the tree that ships this file reads or writes the four tables, the column or
-- the three types, and the generated client loses them with the schema.
--
-- No index, foreign key or policy is dropped by name: a dropped table takes its indexes, its
-- foreign keys and its row-security policy with it ("CrmConnection", "CrmContact" and
-- "CrmActivity" carry `tenant_isolation`; "CrmSyncLog" carries none), and the dropped column has
-- no index and no constraint. "SocialMessage" keeps its policy and every index.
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
--   `prisma migrate resolve --rolled-back 20261210000000_remove_crm_schema` and then
--   `prisma migrate deploy`, which runs the file from its top.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file (tables, types and column).
-- - The order keeps an abort as harmless as it can be for a release that still runs on the old
--   structure. "CrmSyncLog" leaves before "CrmConnection", which its foreign key references. The
--   four tables leave first: the release before this file reads "CrmContact" only in the inbox
--   triage's contact lookup, whose failure fails that triage job alone, "CrmConnection" and
--   "CrmSyncLog" only in its CRM routes, and "CrmActivity" nowhere a request or a job reaches.
--   Dropping a table whose foreign key points to "Account" also locks
--   "Account", so this is where a lock timeout is most likely to stop the file. The three types,
--   which only those tables use, follow. The column leaves last: that release names it in every
--   read of the inbox and every write of a message.
--
-- WHEN TO APPLY IT. With every process of the previous release stopped. That release reads and
-- writes "SocialMessage"."crmContactId" and reads "CrmContact"; the release that ships this file
-- names none of them, so it runs before and after this file alike. There is no way back: an
-- application rolled back after this file needs the tables and the column restored by a new
-- migration first, and their rows are not restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the four tables and the values of the
-- column, where an earlier release wrote them: CRM connections' OAuth access and refresh tokens,
-- stored in plaintext; third parties' personal data held on CRM contacts and the contact e-mail
-- addresses on activities; and the link from a message to a contact. Before the file is applied
-- to a database, an operator counts those rows and values on it with the query below, and keeps
-- a copy of whatever an obligation requires. Where the count of connections is not zero, each
-- connection's grant is revoked at HubSpot or Salesforce before the file is applied: the file
-- destroys the stored tokens and revokes nothing, and a provider honours a grant until it is
-- revoked or expires, so a copy of a token that left the database earlier would keep working.
-- Where every count is zero, the file destroys no row and no value:
--   SELECT (SELECT count(*) FROM "CrmConnection") AS connections,
--          (SELECT count(*) FROM "CrmContact") AS contacts,
--          (SELECT count(*) FROM "CrmActivity") AS activities,
--          (SELECT count(*) FROM "CrmSyncLog") AS sync_logs,
--          (SELECT count(*) FROM "SocialMessage" WHERE "crmContactId" IS NOT NULL) AS linked;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "CrmSyncLog";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "CrmConnection";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "CrmContact";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "CrmActivity";

DROP TYPE IF EXISTS "CrmActivityType";
DROP TYPE IF EXISTS "CrmPlatform";
DROP TYPE IF EXISTS "SyncStatus";

-- squawk-ignore ban-drop-column
ALTER TABLE "SocialMessage" DROP COLUMN IF EXISTS "crmContactId";

RESET lock_timeout;
RESET statement_timeout;
