/**
 * @file ipAllowlistFixture.ts
 * @description The IP allowlist of an integration suite. The settings are one row the whole
 *              database shares, so the row is given back as it was found, column by column: the
 *              column of the list holds NULL until a list is saved, which the client reads as an
 *              empty one, so it is read and given back as the database holds it and not as the
 *              client reads it. Everything goes over the owner channel.
 * @layer infrastructure
 */
import assert from "node:assert/strict";
import type { PrismaClient } from "@infra/prisma";

/** The two fields the check reads. */
interface Allowlist {
  readonly ipAllowlistEnabled: boolean;
  readonly ipAllowlist: string[];
}

/** The id the seed and the application give the row. */
const SETTINGS_ID = "security-singleton";

/** The rows an installation has before any list is saved, and what creates each. */
const UNSAVED_ROWS = {
  "as the seed leaves it": {
    id: SETTINGS_ID,
    sessionTimeoutMinutes: 15,
    maxLoginAttempts: 5,
    passwordMinLength: 8,
  },
  "as the application creates it": { id: SETTINGS_ID },
  absent: null,
} as const;

/** One of those rows. */
export type UnsavedRow = keyof typeof UNSAVED_ROWS;

/** Every one of them. */
export const UNSAVED_ROW_STATES = Object.keys(UNSAVED_ROWS) as readonly UnsavedRow[];

/**
 * @function makeIpAllowlistFixture
 * @description Builds the fixture of one suite over its owner-channel client.
 * @param prisma - The owner-channel client
 * @returns `begin`, which puts the row in one of the states no list was saved in; `write`, which
 *   stores a list; `turnOn`, which turns on the list the row holds, whatever it is; `read`, which
 *   reads it as the application does; and `restore`, which gives the row back as it was before the
 *   first change
 */
export function makeIpAllowlistFixture(prisma: PrismaClient) {
  /** The row as the database holds it: null when there was none, undefined before the first change. */
  let found: string | null | undefined;

  async function keepFound(): Promise<void> {
    if (found !== undefined) return;
    const rows = await prisma.$queryRaw<{ row: string }[]>`
      SELECT to_jsonb(s)::text AS row FROM "SecuritySettings" s`;
    found = rows[0]?.row ?? null;
  }

  return {
    async read(): Promise<Allowlist | null> {
      return prisma.securitySettings.findFirst({
        select: { ipAllowlistEnabled: true, ipAllowlist: true },
      });
    },

    async begin(state: UnsavedRow): Promise<void> {
      await keepFound();
      await prisma.securitySettings.deleteMany();
      const data = UNSAVED_ROWS[state];
      if (data === null) return;
      await prisma.securitySettings.create({ data });
      const [stored] = await prisma.$queryRaw<{ unsaved: boolean }[]>`
        SELECT "ipAllowlist" IS NULL AS unsaved FROM "SecuritySettings"`;
      assert.deepEqual(stored, { unsaved: true }, "no list was saved in this state");
    },

    async write(list: Allowlist): Promise<void> {
      await keepFound();
      const { count } = await prisma.securitySettings.updateMany({ data: list });
      if (count === 0) await prisma.securitySettings.create({ data: { id: SETTINGS_ID, ...list } });
    },

    async turnOn(): Promise<void> {
      await keepFound();
      const { count } = await prisma.securitySettings.updateMany({
        data: { ipAllowlistEnabled: true },
      });
      assert.equal(count, 1, "there is a row to turn on");
    },

    async restore(): Promise<void> {
      if (found === undefined) return;
      await prisma.securitySettings.deleteMany();
      if (found === null) return;
      await prisma.$executeRaw`
        INSERT INTO "SecuritySettings"
        SELECT * FROM jsonb_populate_record(NULL::"SecuritySettings", ${found}::jsonb)`;
    },
  };
}
