-- Four tables of Instagram stories and video processing that nothing writes or reads leave, with
-- the four enum types only they use. The application that ships with this file neither reads nor
-- writes any of them.
--
-- WHAT LEAVES AND WHY. Each structure is listed with its reason.
-- - "InstagramStoryProject": a sequence of Instagram stories of a customer project, with a name,
--   a description, a schedule and its time zone, a status, a progress, result counts and the last
--   error. Nothing writes or reads it: no route, worker, repository or screen names it.
-- - "InstagramStory": one story of such a sequence, with its order, its media, its text, its
--   colours, the position and style of its text, its stickers, a processing status, the URLs of
--   the processed media and of a thumbnail, the id Instagram gave the published story, its
--   publication and expiry times and its view, reply, share, tap and exit counts. Nothing writes
--   or reads it.
-- - "VideoProcessingJob": a job that splits or re-encodes a customer's video for Instagram, with
--   the source media, its URL, duration and size, the target content type, the split and quality
--   settings, a status, a progress and a step, segment counts, the output folder and size, and the
--   last error. Nothing writes or reads it: the Instagram provider prepares a Reels video without
--   storing a job.
-- - "VideoSegment": one segment of such a job, with its order, its URL, its duration, its start
--   and end times, its size, a status, a thumbnail URL, its dimensions, bitrate, frame rate and
--   format, the id Instagram gave the published media and its publication time. Nothing writes or
--   reads it.
-- - "StoryProjectStatus", "StoryStatus", "VideoProcessingStatus" and "SegmentStatus": each is used
--   by one of the four tables alone. No column of another table, view, function or trigger uses
--   any of them. "InstagramContentType" stays: "SchedulingRule" uses it.
--
-- THE FOUR LINTER EXCEPTIONS. squawk's `ban-drop-table` stays on for every migration
-- (.squawk.toml). Each of the four ignore comments below covers the one statement under it, and
-- no other statement of this file trips a rule: squawk 2.49.0 run on this file without the four
-- comments reports those four statements alone, one `ban-drop-table` per table. Each exception
-- stands because its statement destroys nothing a reader or a writer uses: no source, worker,
-- seed, script, test helper, mock or client type of the tree that ships this file reads or writes
-- the four tables, by the model's name, by the client's accessor, by the stored name or by raw
-- SQL, and the generated client loses the four models and the four enums with the schema.
--
-- TENANT ISOLATION. Two of the four carry an "accountId", sit in the tenant guard's set and hold
-- the row-security policy `tenant_isolation`: "InstagramStoryProject" and "VideoProcessingJob".
-- Each takes its policy with it, and the tenant guard's set loses both models in the same change,
-- so the set and the policies stay one to one. "InstagramStory" and "VideoSegment" carry no
-- "accountId" and hold no policy: their rows are scoped through their parent.
--
-- No index, foreign key, constraint or policy is dropped by name: a dropped table takes its
-- primary key, its other indexes (twenty-one across the four, with the unique indexes on
-- ("storyProjectId", "sequence") of "InstagramStory" and on ("processingJobId", "sequence") of
-- "VideoSegment"), its foreign keys (eight across the four: to "Account" and "Project" from both
-- parents, to "PostMedia" from "InstagramStory" and "VideoProcessingJob", and from each child to
-- its parent), and "VideoSegment" takes its check constraint "VideoSegment_time_range_check" with
-- it. "Account", "Project" and "PostMedia" keep their constraints, every index and their row
-- security, and every other table keeps its policy.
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
--   `prisma migrate resolve --rolled-back 20261212010000_remove_unused_instagram_story_and_video_tables`
--   and then `prisma migrate deploy`, which runs the file from its top. Where the abort was a
--   lock timeout, the long readers of the four tables and of "Account", "Project" and "PostMedia"
--   are drained first, or the second run meets the same wait: a drop takes an exclusive lock on
--   its own table too, so a transaction left open after reading one of the four, the count query
--   below included, stops its drop as a reader of a referenced table does.
-- - `IF EXISTS` would also pass over a misspelt name: `prisma migrate diff` reports no difference
--   after this file (tables and types).
-- - The order keeps an abort harmless. Dropping a table removes its foreign keys' triggers from
--   the tables they reference, which takes a lock on each of them that waits for every open
--   reader: "InstagramStory" waits on "InstagramStoryProject" and "PostMedia",
--   "InstagramStoryProject" on "Account" and "Project", "VideoSegment" on "VideoProcessingJob",
--   and "VideoProcessingJob" on "Account", "Project" and "PostMedia". A lock timeout therefore
--   stops the file at a table drop. Each child leaves before its parent, so no drop meets a
--   foreign key of a table still standing. Whatever tables left before the abort, the rest stay
--   as they were, and no release reads either. The four types leave after the four tables, their
--   only users, so an abort among them leaves types that no column uses.
--
-- WHEN TO APPLY IT. At any point of the rollout. Neither the previous release nor the one that
-- ships this file reads or writes the four tables or the four types: the previous release names
-- them in its generated client, in the type re-exports of that client and, for
-- "InstagramStoryProject" and "VideoProcessingJob", in the tenant guard's set, which scopes the
-- queries of a model and issues none of its own. The schema sets no `relationMode`, so a
-- deletion of an "Account", a "Project" or a "PostMedia" row reaches the four tables through the
-- database's own foreign keys and never through a query of the client: a process of either
-- release runs before and after this file alike. There is no way back: an application that needs
-- the structures again brings them back by a new migration, and their rows are not restored.
--
-- WHAT IT DESTROYS THAT CANNOT BE REBUILT. The rows of the four tables, wherever a write outside
-- the application left them. Among them is personal data: the text and stickers written on a
-- story, free text that can name a person; the URLs of a customer's source videos, processed
-- media, segments and thumbnails, whose media can show a person; and the ids Instagram gave the
-- published stories and media, which tie a row to an Instagram account's content. With them go
-- the names and descriptions of the story sequences, their schedules and time zones, the
-- statuses, settings, counts and analytics, and the error texts. The posts' media
-- ("PostMedia") stay. Before the file is applied to a database, an operator counts those rows on
-- it with the query below, run as the owner of the tables: the application role sees no row of
-- "InstagramStoryProject" or "VideoProcessingJob" while no tenant is bound, because their
-- row-security policy applies to it, so its count of those two reads zero whatever they hold. An
-- operator keeps a copy of whatever an obligation requires. Where every count is zero, the file
-- destroys no row:
--   SELECT (SELECT count(*) FROM "InstagramStoryProject") AS story_sequences,
--          (SELECT count(*) FROM "InstagramStory") AS stories,
--          (SELECT count(*) FROM "VideoProcessingJob") AS video_jobs,
--          (SELECT count(*) FROM "VideoSegment") AS video_segments;

SET lock_timeout = '5s';
SET statement_timeout = '60s';

-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "InstagramStory";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "InstagramStoryProject";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "VideoSegment";
-- squawk-ignore ban-drop-table
DROP TABLE IF EXISTS "VideoProcessingJob";

DROP TYPE IF EXISTS "StoryStatus";
DROP TYPE IF EXISTS "StoryProjectStatus";
DROP TYPE IF EXISTS "SegmentStatus";
DROP TYPE IF EXISTS "VideoProcessingStatus";

RESET lock_timeout;
RESET statement_timeout;
