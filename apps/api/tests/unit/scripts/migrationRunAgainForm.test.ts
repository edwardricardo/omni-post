/**
 * @file migrationRunAgainForm.test.ts
 * @description Holds the form of every forward migration written as statements that can run
 *   again: the session sets `lock_timeout` and `statement_timeout` as its first two statements
 *   and resets both as its last two, the file opens no transaction and no dollar-quoted block,
 *   and every DROP that names an object carries IF EXISTS. Prisma Migrate sends such a file
 *   statement by statement, each committing as it ends, so an abort leaves the statements before
 *   it applied and the recovery runs the file again from its top.
 * @layer infrastructure
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { findMonorepoRoot } from "@packages/vitest-shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = path.join(REPO_ROOT, "infra/prisma/migrations");
/** The first migration directory written as statements that can run again. */
const FIRST_RUN_AGAIN_MIGRATION = "20261209000000";
/** The newest migration of that form, so a scan that reads no directory fails. */
const NEWEST_RUN_AGAIN_MIGRATION = "20261212010000_remove_unused_instagram_story_and_video_tables";

/** A migration directory's name: its fourteen-digit timestamp, an underscore and its subject. */
const MIGRATION_DIRECTORY = /^\d{14}_/;
/** The most words an object kind takes between DROP and IF EXISTS, as MATERIALIZED VIEW does. */
const LONGEST_OBJECT_KIND = 2;

/** A migration's SQL text. */
const sqlOf = (name: string): string =>
  readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8");

/** The statement lines of a SQL text, trimmed, with its blank lines and its comment lines left out. */
const statementLines = (sql: string): string[] =>
  sql
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line !== "" && !line.startsWith("--"));

/** The statements of a SQL text, each on one line, with the text of its string literals left out. */
const statementsOf = (sql: string): string[] =>
  statementLines(sql)
    .join(" ")
    .replace(/'[^']*'/g, "''")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");

/**
 * Whether the DROP at a position of a statement's words can run again. A DROP that names an
 * object can when IF EXISTS follows its object kind. DROP DEFAULT and DROP NOT NULL name no
 * object, PostgreSQL defines no IF EXISTS for them, and each leaves the same column when it runs
 * twice.
 */
const dropRunsAgain = (words: string[], at: number): boolean => {
  const after = words
    .slice(at + 1, at + 1 + LONGEST_OBJECT_KIND + 2)
    .map((word) => word.toUpperCase());
  if (after[0] === "DEFAULT" || (after[0] === "NOT" && after[1] === "NULL")) {
    return true;
  }
  const ifAt = after.indexOf("IF");
  return (
    ifAt >= 1 &&
    ifAt <= LONGEST_OBJECT_KIND &&
    after[ifAt + 1] === "EXISTS" &&
    after.slice(0, ifAt).every((word) => /^[A-Z]+$/.test(word))
  );
};

/** The statements of a SQL text that break the form: a transaction, a dollar-quoted block, a DROP that cannot run again. */
const offendersOf = (sql: string): string[] =>
  statementsOf(sql).filter((statement) => {
    const words = statement.split(" ");
    return (
      /^(BEGIN|COMMIT|ROLLBACK|START TRANSACTION)\b/i.test(statement) ||
      /\$[A-Za-z_]*\$/.test(statement) ||
      words.some((word, at) => word.toUpperCase() === "DROP" && !dropRunsAgain(words, at))
    );
  });

/** The migration directories written as statements that can run again, oldest first. */
const runAgainMigrations = (): string[] =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        MIGRATION_DIRECTORY.test(entry.name) &&
        entry.name >= FIRST_RUN_AGAIN_MIGRATION
    )
    .map((entry) => entry.name)
    .sort();

describe("forward migrations written to run again", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the two session timeouts first and their two resets last given each migration of that form", () => {
    const names = runAgainMigrations();

    const shapes = names.map((name) => {
      const lines = statementLines(sqlOf(name));
      return {
        name,
        head: lines.slice(0, 2).map((line) => line.replace(/'[^']*'/, "'<value>'")),
        tail: lines.slice(-2),
      };
    });

    expect(names).toContain(NEWEST_RUN_AGAIN_MIGRATION);
    expect(shapes).toEqual(
      names.map((name) => ({
        name,
        head: ["SET lock_timeout = '<value>';", "SET statement_timeout = '<value>';"],
        tail: ["RESET lock_timeout;", "RESET statement_timeout;"],
      }))
    );
  });

  it("returns no transaction, no dollar-quoted block and no DROP without IF EXISTS given each migration of that form", () => {
    const names = runAgainMigrations();

    const offenders = names.flatMap((name) =>
      offendersOf(sqlOf(name)).map((statement) => `${name}: ${statement}`)
    );

    expect(offenders).toEqual([]);
  });

  it("returns each statement whose DROP of an object carries no IF EXISTS given the DROP is split across lines or sits inside an ALTER", () => {
    const sql = [
      "DROP",
      '  TABLE "Orders";',
      'ALTER TABLE "Orders"',
      '  DROP COLUMN "note";',
      'DROP TABLE IF EXISTS "Kept";',
    ].join("\n");

    const offenders = offendersOf(sql);

    expect(offenders).toEqual(['DROP TABLE "Orders"', 'ALTER TABLE "Orders" DROP COLUMN "note"']);
  });

  it("returns no offender given a DROP whose object kind takes two words, a DROP that names no object and the word inside a string literal", () => {
    const sql = [
      'DROP MATERIALIZED VIEW IF EXISTS "Totals";',
      'DROP INDEX CONCURRENTLY IF EXISTS "Orders_createdAt_idx";',
      'ALTER TABLE "Orders" ALTER COLUMN "note" DROP DEFAULT;',
      'ALTER TABLE "Orders" ALTER COLUMN "note" DROP NOT NULL;',
      "COMMENT ON TABLE \"Orders\" IS 'the rows a later migration will DROP';",
    ].join("\n");

    const offenders = offendersOf(sql);

    expect(offenders).toEqual([]);
  });

  it("returns each statement that opens or ends a transaction or holds a dollar-quoted block, tagged or not", () => {
    const sql = ["BEGIN;", "DO $body$ SELECT 1 $body$;", "DO $$ SELECT 1 $$;", "COMMIT;"].join(
      "\n"
    );

    const offenders = offendersOf(sql);

    expect(offenders).toEqual([
      "BEGIN",
      "DO $body$ SELECT 1 $body$",
      "DO $$ SELECT 1 $$",
      "COMMIT",
    ]);
  });
});
