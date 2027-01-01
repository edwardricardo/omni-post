-- "SecuritySettings": validates the constraint 20261231140000_ip_allowlist_on_needs_an_entry adds.
--
-- That file turned off every list that was on with no entry, and the constraint has refused a new
-- one since, so no row can fail here. VALIDATE takes a lock that blocks neither reads nor writes
-- while it reads the table. It is a file of its own, as the schema conventions ask for, so an abort
-- here is recovered without adding the constraint again.
--
-- HOW IT RECOVERS. Validating a constraint that is already valid changes nothing, so the file can
-- run again. After an abort: `prisma migrate resolve --rolled-back
-- 20261231140100_ip_allowlist_on_needs_an_entry_validate`, and then `prisma migrate deploy`.

SET lock_timeout = '5s';
SET statement_timeout = '60s';

ALTER TABLE "SecuritySettings"
    VALIDATE CONSTRAINT "SecuritySettings_ipAllowlist_entry_while_on_check";

RESET lock_timeout;
RESET statement_timeout;
