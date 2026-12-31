-- "SecuritySettings": an IP allowlist that is on has at least one entry.
--
-- WHY. The list limits the administration to the addresses it covers, and a list that is on with
-- no entry covers none, so it would refuse every administrator. The application never saves one:
-- a save that turns the list on, or changes it while it is on, must cover the address it comes
-- from. The constraint holds the same against a writer that is not the application.
--
-- THE EXPRESSION. "ipAllowlist" holds NULL until a list is saved, and "cardinality" of NULL is
-- NULL. A CHECK accepts a NULL result, so without the COALESCE the list that was never given an
-- entry would pass.
--
-- THE ROWS IT FINDS. A list that is on with no entry is turned off: it names no address, so there
-- is nothing it could be keeping, and an administrator turns it on again from the portal, with
-- entries. "updatedAt" always moves forward, past a value ahead of this server's clock too, because
-- a save is accepted only on the version it read. "updatedBy" is emptied, because no administrator
-- made this change. No row is added to "AuditLog": a migration inserts none. To know beforehand
-- whether a database holds such a list:
--   SELECT count(*) FROM "SecuritySettings"
--    WHERE "ipAllowlistEnabled" AND COALESCE(cardinality("ipAllowlist"), 0) = 0;
--
-- THE ORDER. Each statement commits as it ends. The constraint is added before the rows are
-- changed, so no list can be turned on with no entry between the two. It is added NOT VALID, which
-- reads no row, and the companion 20261231140100_ip_allowlist_on_needs_an_entry_validate reads them.
--
-- HOW IT RECOVERS. Every statement can run again. The DROP and the ADD are one statement: a run
-- that finds the constraint replaces it with no moment without it, and one that aborts there leaves
-- it as it was. After an abort: `prisma migrate resolve --rolled-back
-- 20261231140000_ip_allowlist_on_needs_an_entry`, and then `prisma migrate deploy`, which runs the
-- file from its top.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

ALTER TABLE "SecuritySettings"
    DROP CONSTRAINT IF EXISTS "SecuritySettings_ipAllowlist_entry_while_on_check",
    ADD CONSTRAINT "SecuritySettings_ipAllowlist_entry_while_on_check"
    CHECK (NOT "ipAllowlistEnabled" OR COALESCE(cardinality("ipAllowlist"), 0) > 0)
    NOT VALID;

UPDATE "SecuritySettings"
   SET "ipAllowlistEnabled" = false,
       "updatedAt" = GREATEST(now(), "updatedAt" + interval '1 millisecond'),
       "updatedBy" = NULL
 WHERE "ipAllowlistEnabled" AND COALESCE(cardinality("ipAllowlist"), 0) = 0;

RESET lock_timeout;
RESET statement_timeout;
