/**
 * @file securitySettingsAllowlistEntry.integration.test.ts
 * @description The database's own rule over the IP allowlist: a stored list that is on has at least
 *              one entry, whoever writes the row, and the migration that brings the rule turns off
 *              a list that is on with none and changes no other row. The migration is run from its
 *              shipped files, over rows of this suite, in a transaction that is always rolled back.
 *              Requires Postgres up (`pnpm db:up`).
 * @layer infrastructure
 */
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { PrismaClient } from "@infra/prisma";
import {
  assertSeedChannelConfigured,
  createSeedPrismaClient,
} from "../helpers/seedPrismaClient.js";

// Module scope on purpose: a missing seed channel aborts the file before any test is registered.
assertSeedChannelConfigured();

const MIGRATIONS = new URL("../../../../../infra/prisma/migrations/", import.meta.url);
const RULE = "SecuritySettings_ipAllowlist_entry_while_on_check";
const BEFORE = new Date("2026-01-02T03:04:05.000Z");
/** A version ahead of the database's clock, as a save by a server whose clock runs fast leaves it. */
const AHEAD = new Date("2999-01-02T03:04:05.000Z");

/** The client inside an interactive transaction. */
type Transaction = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

/** A stored row, every column of it, as the database writes it in JSON. */
type StoredRow = Record<string, unknown> & { readonly id: string; readonly updatedAt: string };

/** Ends a transaction whose work is only observed. */
class Undo extends Error {}

/** The statements of a shipped migration, whose comments stand on lines of their own. */
function statementsOf(name: string): string[] {
  return readFileSync(new URL(`${name}/migration.sql`, MIGRATIONS), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(";")
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

describe("The IP allowlist the database accepts (integration)", () => {
  const prisma: PrismaClient = createSeedPrismaClient();

  after(async () => {
    await prisma.$disconnect();
  });

  /** Runs the work in a transaction over an empty table, and undoes it whatever it did. */
  async function undone(work: (tx: Transaction) => Promise<void>): Promise<void> {
    await assert.rejects(
      prisma.$transaction(async (tx) => {
        await tx.securitySettings.deleteMany();
        await work(tx);
        throw new Undo();
      }),
      Undo
    );
  }

  /**
   * Stores a row as SQL does, so that a list never saved is the NULL the column then holds. No
   * other setting has the value the column is born with, so a change of any of them is seen.
   */
  async function store(
    tx: Transaction,
    id: string,
    on: boolean,
    list: string[] | null,
    updatedAt = BEFORE
  ) {
    await tx.$executeRaw`
      INSERT INTO "SecuritySettings" (
        "id", "require2FA", "sessionTimeoutMinutes", "maxLoginAttempts", "passwordMinLength",
        "requireUppercase", "requireSpecialChar", "ipAllowlistEnabled", "ipAllowlist",
        "updatedAt", "updatedBy")
      VALUES (${id}, true, 45, 7, 12, true, true, ${on}, ${list}::text[],
        ${updatedAt}, 'an-administrator')`;
  }

  /** Every stored row, by id. */
  async function stored(tx: Transaction): Promise<Map<string, StoredRow>> {
    const rows = await tx.$queryRaw<{ row: StoredRow }[]>`
      SELECT to_jsonb(s) AS row FROM "SecuritySettings" s`;
    return new Map(rows.map(({ row }) => [row.id, row]));
  }

  /** Whether the database refuses at this moment a list that is on and was never given an entry. */
  async function refusesNow(tx: Transaction): Promise<boolean> {
    await tx.$executeRaw`SAVEPOINT attempt`;
    const refused = await store(tx, "forbidden", true, null).then(
      () => false,
      (error: unknown) => String(error).includes(RULE)
    );
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT attempt`;
    return refused;
  }

  for (const [what, list] of [
    ["was never given an entry", null],
    ["is empty", []],
  ] as const) {
    it(`refuses a new row whose list is on and ${what}`, async () => {
      await undone(async (tx) => {
        await assert.rejects(store(tx, "on", true, list && [...list]), (error: unknown) =>
          String(error).includes(RULE)
        );
      });
    });

    it(`refuses to turn on a stored list that ${what}`, async () => {
      await undone(async (tx) => {
        await store(tx, "off", false, list && [...list]);

        await assert.rejects(
          tx.securitySettings.updateMany({ data: { ipAllowlistEnabled: true } }),
          (error: unknown) => String(error).includes(RULE)
        );
      });
    });
  }

  it("refuses to take the last entry of a list that is on", async () => {
    await undone(async (tx) => {
      await store(tx, "on", true, ["192.0.2.0/24"]);

      await assert.rejects(
        tx.securitySettings.updateMany({ data: { ipAllowlist: [] } }),
        (error: unknown) => String(error).includes(RULE)
      );
    });
  });

  it("accepts a list that is on with an entry, and one that is off with or without entries", async () => {
    await undone(async (tx) => {
      await store(tx, "a", true, ["192.0.2.0/24"]);
      await store(tx, "b", false, ["192.0.2.0/24"]);
      await store(tx, "c", false, []);
      await store(tx, "d", false, null);

      assert.equal(await tx.securitySettings.count(), 4);
    });
  });

  describe("when the migration brings the rule", () => {
    const bring = statementsOf("20261231140000_ip_allowlist_on_needs_an_entry");
    const validate = statementsOf("20261231140100_ip_allowlist_on_needs_an_entry_validate");

    /** The work over a table that does not have the rule yet. */
    const withoutTheRule = (work: (tx: Transaction) => Promise<void>) =>
      undone(async (tx) => {
        await tx.$executeRawUnsafe(
          `ALTER TABLE "SecuritySettings" DROP CONSTRAINT IF EXISTS "${RULE}"`
        );
        await work(tx);
      });

    async function run(tx: Transaction, statements: readonly string[]): Promise<void> {
      for (const statement of statements) await tx.$executeRawUnsafe(statement);
    }

    it("turns off each list that is on with no entry, and changes nothing else", async () => {
      let before = new Map<string, StoredRow>();
      let afterwards = new Map<string, StoredRow>();
      let validated: { convalidated: boolean }[] = [];

      await withoutTheRule(async (tx) => {
        await store(tx, "on-never-given", true, null);
        await store(tx, "on-empty", true, [], AHEAD);
        await store(tx, "on-with-entry", true, ["192.0.2.0/24"]);
        await store(tx, "off-never-given", false, null);
        await store(tx, "off-empty", false, []);
        before = await stored(tx);

        await run(tx, [...bring, ...validate]);

        afterwards = await stored(tx);
        validated =
          await tx.$queryRaw`SELECT convalidated FROM pg_constraint WHERE conname = ${RULE}`;
      });

      const expected = new Map(before);
      for (const id of ["on-never-given", "on-empty"]) {
        const was = before.get(id);
        const is = afterwards.get(id);
        assert.ok(was && is);
        assert.ok(new Date(is.updatedAt) > new Date(was.updatedAt), `${id} has a later version`);
        expected.set(id, {
          ...was,
          ipAllowlistEnabled: false,
          updatedBy: null,
          updatedAt: is.updatedAt,
        });
      }
      assert.deepEqual(afterwards, expected);
      assert.deepEqual(validated, [{ convalidated: true }]);
    });

    it("keeps the rule after every statement of a run that follows an aborted one", async () => {
      // Prisma commits each statement as it ends, so what one leaves is what other writers meet.
      const unprotected: string[] = [];

      await withoutTheRule(async (tx) => {
        await run(tx, bring);
        for (const statement of [...bring, ...validate, ...validate]) {
          await run(tx, [statement]);
          if (!(await refusesNow(tx))) unprotected.push(statement);
        }
      });

      assert.deepEqual(unprotected, []);
    });

    it("has the rule in force before it changes a row", async () => {
      const protectedAt: boolean[] = [];

      await withoutTheRule(async (tx) => {
        for (const statement of bring) {
          if (statement.startsWith("UPDATE")) protectedAt.push(await refusesNow(tx));
          await run(tx, [statement]);
        }
      });

      assert.deepEqual(protectedAt, [true]);
    });
  });
});
