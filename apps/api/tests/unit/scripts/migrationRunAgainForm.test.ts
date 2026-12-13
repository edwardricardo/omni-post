/**
 * @file migrationRunAgainForm.test.ts
 * @description Holds the form of every forward migration written as statements that can run
 *   again: the session sets `lock_timeout` and `statement_timeout` as its first two statements
 *   and resets both as its last two, the file opens no transaction and no dollar-quoted block,
 *   and every DROP carries IF EXISTS. Prisma Migrate sends such a file statement by statement,
 *   each committing as it ends, so an abort leaves the statements before it applied and the
 *   recovery runs the file again from its top.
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

/** A migration's statement lines, trimmed, with its blank lines and its comment lines left out. */
const statementLines = (name: string): string[] =>
  readFileSync(path.join(MIGRATIONS, name, "migration.sql"), "utf8")
    .split("\n")
    .map((line) => line.trim().replace(/\s+/g, " "))
    .filter((line) => line !== "" && !line.startsWith("--"));

/** The migration directories written as statements that can run again, oldest first. */
const runAgainMigrations = (): string[] =>
  readdirSync(MIGRATIONS, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name >= FIRST_RUN_AGAIN_MIGRATION)
    .map((entry) => entry.name)
    .sort();

describe("forward migrations written to run again", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the two session timeouts first and their two resets last given each migration of that form", () => {
    const names = runAgainMigrations();

    const shapes = names.map((name) => {
      const lines = statementLines(name);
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
      statementLines(name)
        .filter(
          (line) =>
            /^(BEGIN|COMMIT|ROLLBACK|START TRANSACTION)\b/i.test(line) ||
            line.includes("$$") ||
            (/^DROP /i.test(line) && !/^DROP [A-Z]+ IF EXISTS /i.test(line))
        )
        .map((line) => `${name}: ${line}`)
    );

    expect(offenders).toEqual([]);
  });
});
