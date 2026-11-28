/**
 * @file seedChannelCredentials.integration.test.ts
 * @description The development seed writes every channel's credentials so that the workers read
 *              them, against a database of its own migrated from empty. Each case runs the seed
 *              once and then reads every channel it wrote through the workers' path:
 *              `createChannelRepository` with the decryptor whose ring `buildWorkerEncryptionKeyRing`
 *              builds from the key and the version the seed was given. Each stored envelope is
 *              stamped with that version, each channel's credentials read back within its own
 *              account's scope, and the same channel read within another seeded account's scope
 *              returns no channel. With `PLATFORM_ENCRYPTION_KEY_VERSION` at 2 the stamp is 2; with
 *              an empty version, which the seed reads as none, it is 1. The third case runs the
 *              seed through `prisma db seed`, the command `infra/prisma/prisma.config.ts` names,
 *              with the version at 2. Each case asserts how the run ended first, with the seed's
 *              output as the message, and then the channels, with no message, so a failure shows
 *              the channels that differed.
 *
 *              The seed runs as `pnpm db:seed` runs it (`tsx --conditions development seed.ts` in
 *              `infra/prisma`), under `NODE_ENV=test`, with a fake administrator password and a
 *              key of this suite's own, on the owner channel's connection to the scratch database,
 *              in a process group of its own. Its process starts with the variables named here
 *              alone, so a version the caller's environment exports does not reach it; the third
 *              case adds the caller's `PATH` and `HOME`. Env files can still fill a variable the
 *              process leaves unset, and none overrides one it sets: under `NODE_ENV=test` the
 *              seed loads the root `.env.test`, and in the third case the Prisma CLI loads the root
 *              `.env` (`infra/prisma/prisma.config.ts`), which the seed it starts inherits. Every
 *              case sets `PLATFORM_ENCRYPTION_KEY_VERSION`, so no file decides the stamp. The
 *              database is emptied before each case, back to what the migration left, because the
 *              seed never rewrites the credentials of a channel that already exists.
 * @layer infrastructure
 */

import { describe, it, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTestPrismaClient, type PrismaClient } from "@infra/prisma";
import { createChannelRepository } from "@adapters/db-prisma";
import {
  buildWorkerEncryptionKeyRing,
  createChannelCredentialsDecryptor,
} from "../../../../apps/workers/src/services/channelCredentialsDecryptor.js";
import { assertSeedChannelConfigured } from "./helpers/seedPrismaClient.js";
import {
  createMigratedScratchDatabase,
  runInOwnProcessGroup,
  type MigratedScratchDatabase,
  type ProcessOutcome,
} from "./helpers/migratedScratchDatabase.js";

assertSeedChannelConfigured();

/** Budget for each hook in this file: the migration in `before` blocks for minutes. */
const HOOK_TIMING = { timeout: 240_000 } as const;

const PRISMA_DIR = fileURLToPath(new URL("../../../../infra/prisma/", import.meta.url));
const PRISMA_REQUIRE = createRequire(path.join(PRISMA_DIR, "package.json"));
const TSX_CLI = PRISMA_REQUIRE.resolve("tsx/cli");
const PRISMA_CLI = PRISMA_REQUIRE.resolve("prisma/build/index.js");

/** How long one run of the seed may take before its process group is ended. */
const SEED_RUN_LIMIT_MS = 180_000;

/** What a case takes besides its seed run: the reads through the repository. */
const CASE_MARGIN_MS = 60_000;

/**
 * The budget of a case that runs the seed `seedRuns` times: every run's limit plus the margin, so a
 * run that hangs is ended by its own limit before the case's timeout cancels it.
 */
function caseTiming(seedRuns: number): { readonly timeout: number } {
  return { timeout: seedRuns * SEED_RUN_LIMIT_MS + CASE_MARGIN_MS };
}

/** The key the seed encrypts with in every case, and the workers' ring decrypts with. */
const SEED_KEY_BASE64 = Buffer.alloc(32, 0x5a).toString("base64");

/** The id prefix of the channels the seed writes for its test accounts, and their credentials. */
const TEST_CHANNEL_PREFIX = "test-ch-";
const TEST_CHANNEL_CREDENTIALS = { token: "TEST_TOKEN" } as const;

/** The id of the demonstration channel, which the seed defines (`infra/prisma/seed.ts`). */
const DEMO_CHANNEL_ID = "dev-x";

/** How the seed is started: as `pnpm db:seed` runs it, or through `prisma db seed`. */
type SeedCommand = "seed-script" | "prisma-db-seed";

/** The variables the seed reads, with `PLATFORM_ENCRYPTION_KEY_VERSION` only when `version` is given. */
function seedEnvironment(databaseUrl: string, version: string | undefined): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "test",
    DATABASE_URL: databaseUrl,
    ADMIN_PASSWORD: "fake-seed-admin-password",
    PLATFORM_ENCRYPTION_KEY: SEED_KEY_BASE64,
    ...(version !== undefined && { PLATFORM_ENCRYPTION_KEY_VERSION: version }),
  };
}

/**
 * Runs the seed once against `databaseUrl` and resolves on its end. `prisma db seed` starts the
 * configured command through a shell, which finds `pnpm` on the caller's `PATH`.
 */
function runSeed(
  command: SeedCommand,
  databaseUrl: string,
  version: string | undefined
): Promise<ProcessOutcome> {
  const env = seedEnvironment(databaseUrl, version);
  if (command === "seed-script") {
    return runInOwnProcessGroup(
      process.execPath,
      [TSX_CLI, "--conditions", "development", "seed.ts"],
      {
        cwd: PRISMA_DIR,
        env,
        timeoutMs: SEED_RUN_LIMIT_MS,
      }
    );
  }
  return runInOwnProcessGroup(process.execPath, [PRISMA_CLI, "db", "seed"], {
    cwd: PRISMA_DIR,
    env: {
      ...env,
      ...(process.env.PATH !== undefined && { PATH: process.env.PATH }),
      ...(process.env.HOME !== undefined && { HOME: process.env.HOME }),
    },
    timeoutMs: SEED_RUN_LIMIT_MS,
  });
}

/** How a run ended, compared whole; its output travels in the assertion's message. */
function endingOf(run: ProcessOutcome): {
  status: number | null;
  signal: NodeJS.Signals | null;
  error: string | null;
} {
  return { status: run.status, signal: run.signal, error: run.error?.message ?? null };
}

/**
 * What a reader depends on in a channel's credentials: the whole object for a test account's
 * channel, whose token this suite knows, and the type of the token for the seed's demonstration
 * channel, whose fixed value this suite does not restate.
 */
function credentialsSeen(channelId: string, credentials: Record<string, unknown>): unknown {
  return channelId.startsWith(TEST_CHANNEL_PREFIX)
    ? credentials
    : { token: typeof credentials.token };
}

/** One seeded channel as the workers see it. */
interface ChannelReading {
  readonly id: string;
  readonly stamp: number;
  readonly ownScope: unknown;
  readonly otherScope: unknown;
}

/**
 * Reads every channel the seed wrote, as the workers do with a ring of `SEED_KEY_BASE64` under
 * `version`: within its own account's scope, and within the scope of another account the seed
 * wrote. Sorted by id.
 */
async function readSeededChannels(
  client: PrismaClient,
  version: number
): Promise<ChannelReading[]> {
  const repository = createChannelRepository(
    {
      decryptCredentials: createChannelCredentialsDecryptor(
        buildWorkerEncryptionKeyRing({
          PLATFORM_ENCRYPTION_KEY: SEED_KEY_BASE64,
          PLATFORM_ENCRYPTION_KEY_VERSION: version,
        })
      ),
    },
    client
  );
  const accounts = await client.account.findMany({ select: { id: true } });
  const rows = await client.channel.findMany({
    select: { id: true, accountId: true, credentialsKeyVersion: true },
    orderBy: { id: "asc" },
  });
  const readings: ChannelReading[] = [];
  for (const row of rows) {
    const own = await repository.getChannelsByIds([row.id], row.accountId);
    const otherAccount = accounts.find((account) => account.id !== row.accountId);
    const other =
      otherAccount === undefined
        ? undefined
        : await repository.getChannelsByIds([row.id], otherAccount.id);
    readings.push({
      id: row.id,
      stamp: row.credentialsKeyVersion,
      ownScope: own.ok
        ? own.value.map((channel) => ({
            id: channel.id,
            credentials: credentialsSeen(channel.id, channel.credentials),
          }))
        : own.error,
      otherScope:
        other === undefined ? "no other account was seeded" : other.ok ? other.value : other.error,
    });
  }
  return readings;
}

/** What every channel's reading must be when the seed stamped `version`. */
function expectedReadings(readings: readonly ChannelReading[], version: number): ChannelReading[] {
  return readings.map((reading) => ({
    id: reading.id,
    stamp: version,
    ownScope: [
      {
        id: reading.id,
        credentials: reading.id.startsWith(TEST_CHANNEL_PREFIX)
          ? TEST_CHANNEL_CREDENTIALS
          : { token: "string" },
      },
    ],
    otherScope: [],
  }));
}

describe(
  "The development seed's channel credentials, read as the workers read them",
  { concurrency: 1 },
  () => {
    let database: MigratedScratchDatabase | undefined;
    let scratch: PrismaClient | undefined;

    before(async () => {
      database = await createMigratedScratchDatabase("omnipost_seed_credentials");
      scratch = createTestPrismaClient(database.url);
    }, HOOK_TIMING);

    after(async () => {
      await scratch?.$disconnect();
      await database?.drop();
    }, HOOK_TIMING);

    // A hook that fails before a case fails that case with the hook's message, so a migration that
    // did not finish is reported here, with its own output, before anything is emptied.
    beforeEach(async () => {
      assert.ok(database, "the scratch database was created");
      database.assertMigrated();
      await database.empty();
    }, HOOK_TIMING);

    /** The scratch database's URL and client, after asserting the migration ran. */
    function migrated(): { url: string; client: PrismaClient } {
      assert.ok(database, "the scratch database was created");
      database.assertMigrated();
      assert.ok(scratch, "a client of the scratch database was built");
      return { url: database.url, client: scratch };
    }

    /**
     * Runs the seed once with `command` and `version`, asserts it exited 0 with its output as the
     * message, and returns every channel's reading under a workers' ring of `readerVersion`, with
     * whether the seed's demonstration channel is among them, so that no case passes over no channel.
     */
    async function seedAndRead(
      command: SeedCommand,
      version: string | undefined,
      readerVersion: number
    ): Promise<{ readings: ChannelReading[]; seededTheDemoChannel: boolean }> {
      const { url, client } = migrated();
      const run = await runSeed(command, url, version);
      assert.deepStrictEqual(
        endingOf(run),
        { status: 0, signal: null, error: null },
        `${run.stdout}${run.stderr}`
      );
      const readings = await readSeededChannels(client, readerVersion);
      return {
        readings,
        seededTheDemoChannel: readings.some((reading) => reading.id === DEMO_CHANNEL_ID),
      };
    }

    it(
      "stamps every channel 2 when the version is 2, and the workers read each one in its own account only",
      caseTiming(1),
      async () => {
        const { readings, seededTheDemoChannel } = await seedAndRead("seed-script", "2", 2);

        assert.deepStrictEqual(
          { seededTheDemoChannel, readings },
          { seededTheDemoChannel: true, readings: expectedReadings(readings, 2) }
        );
      }
    );

    it(
      "stamps every channel 1 when no version is given, and the workers read each one in its own account only",
      caseTiming(1),
      async () => {
        // "No version" is passed as an empty value, not left unset: under NODE_ENV=test the seed
        // loads the root `.env.test`, which fills a variable the process leaves unset but leaves
        // one it sets alone, and the seed reads an empty version as none, as the API does.
        const { readings, seededTheDemoChannel } = await seedAndRead("seed-script", "", 1);

        assert.deepStrictEqual(
          { seededTheDemoChannel, readings },
          { seededTheDemoChannel: true, readings: expectedReadings(readings, 1) }
        );
      }
    );

    it(
      "stamps every channel 2 through prisma db seed when the version is 2, and the workers read each one in its own account only",
      caseTiming(1),
      async () => {
        const { readings, seededTheDemoChannel } = await seedAndRead("prisma-db-seed", "2", 2);

        assert.deepStrictEqual(
          { seededTheDemoChannel, readings },
          { seededTheDemoChannel: true, readings: expectedReadings(readings, 2) }
        );
      }
    );
  }
);
