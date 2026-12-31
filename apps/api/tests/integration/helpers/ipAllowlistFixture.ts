/**
 * @file ipAllowlistFixture.ts
 * @description The IP allowlist of an integration suite. The settings are one row the whole
 *              database shares, so a suite that turns the list on gives the row back as it found
 *              it. The row is written over the owner channel.
 * @layer infrastructure
 */
import type { PrismaClient } from "@infra/prisma";

/** The row's fields the fixture writes and gives back. */
interface Allowlist {
  readonly ipAllowlistEnabled: boolean;
  readonly ipAllowlist: string[];
}

/** The id the application gives the row when it creates it. */
const SETTINGS_ID = "security-singleton";

/**
 * @function makeIpAllowlistFixture
 * @description Builds the fixture of one suite over its owner-channel client.
 * @param prisma - The owner-channel client
 * @returns `write`, which stores the list; `read`, which reads it back; and `restore`, which gives
 *   the row back as it was before the first `write`
 */
export function makeIpAllowlistFixture(prisma: PrismaClient) {
  let found: Allowlist | null | undefined;

  async function read(): Promise<Allowlist | null> {
    return prisma.securitySettings.findFirst({
      select: { ipAllowlistEnabled: true, ipAllowlist: true },
    });
  }

  return {
    read,

    async write(list: Allowlist): Promise<void> {
      if (found === undefined) found = await read();
      const { count } = await prisma.securitySettings.updateMany({ data: list });
      if (count === 0) await prisma.securitySettings.create({ data: { id: SETTINGS_ID, ...list } });
    },

    async restore(): Promise<void> {
      if (found === undefined) return;
      if (found === null) await prisma.securitySettings.deleteMany();
      else await prisma.securitySettings.updateMany({ data: found });
    },
  };
}
