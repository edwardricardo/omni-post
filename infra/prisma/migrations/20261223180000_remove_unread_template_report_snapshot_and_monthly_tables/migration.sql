-- Four tables leave: "ContentTemplate", "ReportSchedule", "event_snapshots" and
-- "AnalyticsMonthlySummary". The application that ships with this file neither reads nor writes
-- any of them.
--
-- WHAT LEAVES AND WHY.
-- - "ContentTemplate": the first shape of a content template, with a version chain onto itself.
--   No code of the application writes or reads a row: "Template" is the live table.
-- - "ReportSchedule": the cron, time zone, format and recipients of a scheduled custom report.
--   Its one writer was a route that answered 401 to every caller, and nothing read a row to send
--   a report. "ScheduledReport" is the live table.
-- - "event_snapshots" (model EventSnapshot): the latest state of an event stream, one row per
--   stream. Nothing writes or reads it: no aggregate is rebuilt from events.
-- - "AnalyticsMonthlySummary": the analytics of a channel by month. Nothing ever wrote a row, and
--   its one reader was a query no route resolved. The daily table stays, and a month is the sum
--   of its days.
-- No enum type leaves: "ReportFormat" is still a column type of "ScheduledReport", and "Provider"
-- of many tables.
--
-- THE LINTER EXCEPTIONS. squawk's `ban-drop-table` stays on for every migration (.squawk.toml).
-- Each `-- squawk-ignore` below covers the one statement under it, and no other statement of this
-- file trips a rule. They stand because the statements destroy nothing a reader or a writer uses:
-- no source, worker, seed, test helper, mock or client type of the tree that ships this file
-- reads or writes the four tables, and the generated client loses them with the schema.
--
-- No index, foreign key or policy is dropped by name: each table takes its own with it.
-- "ContentTemplate" takes its foreign keys to "Account", "Project" and itself, and its
-- `tenant_isolation` row-security policy; the tenant guard of the client drops the model in the
-- same change. "ReportSchedule" takes its foreign key to "CustomReport" and carries no policy,
-- since its rows are scoped through their report. "AnalyticsMonthlySummary" takes its foreign keys
-- to "Post" and "Channel" and carries no policy either. "event_snapshots" has neither.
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
--   --rolled-back 20261223180000_remove_unread_template_report_snapshot_and_monthly_tables`
--   and then `prisma migrate deploy`, which runs the file from its top.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file.
-- - The four drops are independent, so an abort between two of them leaves tables no code uses.
--   Dropping "ContentTemplate" also locks "Account" and "Project", and dropping "ReportSchedule"
--   locks "CustomReport", and dropping "AnalyticsMonthlySummary" locks "Post" and "Channel".
--
-- WHEN TO APPLY IT. With every process of the previous release stopped; in a rolling deploy,
-- after the last of them has stopped. There is no way back: an application rolled back after this
-- file needs the tables restored by a new migration first, and their rows are not restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the four tables, wherever a write outside
-- the application left them. The recipients of a report schedule are e-mail addresses. Measure a
-- deployed database before the file runs, and keep a copy of whatever an obligation requires:
--   SELECT (SELECT count(*) FROM "ContentTemplate") AS templates,
--          (SELECT count(*) FROM "ReportSchedule") AS schedules,
--          (SELECT count(*) FROM "event_snapshots") AS snapshots,
--          (SELECT count(*) FROM "AnalyticsMonthlySummary") AS monthly_rows;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "ContentTemplate";

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "ReportSchedule";

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "event_snapshots";

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "AnalyticsMonthlySummary";

RESET lock_timeout;
RESET statement_timeout;
