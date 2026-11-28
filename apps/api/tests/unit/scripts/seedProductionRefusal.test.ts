/**
 * @file seedProductionRefusal.test.ts
 * @description Runs the development seed as a process, the way `pnpm db:seed` runs it
 *   (`tsx --conditions development seed.ts` in `infra/prisma`, as an ES module), and pins every
 *   effect it has under a production environment, wherever `NODE_ENV=production` comes from: it ends
 *   with exit code 1, writes the guard's reason to stderr and nothing to stdout, and never opens a
 *   connection to the database it was given.
 *
 *   The first case sets `NODE_ENV=production` in the process environment and runs the seed where it
 *   lives. The second sets it only in the env file, the accident of a production host that keeps it
 *   there and runs the seed with no `NODE_ENV` in the process. The seed loads `.env` from two levels
 *   above itself, so that case runs a copy of the seed in a fixture of its own under the system
 *   temporary directory: the real `package.json`, `node_modules`, `generated` and `src` of
 *   `infra/prisma` are linked beside the copy, so it runs as the same ES module, and an env file at
 *   the fixture's root holds only `NODE_ENV=production`. The fixture is removed when the case ends,
 *   whatever its result, and the repository's own env files are never written.
 *
 *   The seed loads its env file before its guard runs. In the first case an env file at the
 *   repository root, when the machine has one, is therefore loaded, but it cannot override a
 *   variable the process already sets, and the environment rule, which reads only `NODE_ENV`, ends
 *   the run before anything else is read, so the outcome is the same with no file and with a
 *   well-formed one. A file Node cannot parse ends the seed with the loader's own error before the
 *   guard runs.
 *
 *   The guard accepts only `development`, `test` and an unset `NODE_ENV`. A case sets `staging` in
 *   the process and runs the seed in a fixture with no generated client linked and an env file
 *   that sets nothing: it ends exactly as under production, with the reason naming `staging`,
 *   before the seed loads any module with an effect.
 *
 *   The seed also takes no default administrator password. Under a development environment with no
 *   `ADMIN_PASSWORD` it ends with exit code 1, writes the password rule's reason to stderr and
 *   nothing to stdout, and opens no connection. That case runs in a fixture whose env file sets no
 *   password, so an env file at the repository root cannot change its result. A last case sets
 *   `ADMIN_PASSWORD` only in the fixture's env file: the seed is not refused, goes on and opens a
 *   connection, which shows it reads the variable after its env file is loaded. The cases under
 *   production and staging set no password and still end with the environment rule's reason: that
 *   rule runs first.
 *
 *   The seed loads every module that is not pure data only once both rules allow it to run. One
 *   case runs it under production in a fixture with no generated client linked: it still ends with
 *   the guard's reason, not with the loader's error. Another runs it under production in a fixture
 *   whose copy of the channel credentials module, the seed's way to the shared cipher, throws when
 *   it is loaded: the run still ends with the guard's reason, so a refused seed loads no cipher.
 *   Another sets `LOG_LEVEL` only in the fixture's env file, to a level pino does not know: pino
 *   checks the level when the logger is built and refuses an unknown one with an error that names
 *   it, so a run that ends with that refusal, before any connection, shows the logger was built
 *   from the env file's value. A known level would leave nothing to observe here, since the seed
 *   writes its first line only after the database has answered.
 *
 *   Past both rules, under a development environment with an administrator password, the seed
 *   refuses a key that does not decode to 32 bytes with the message of the shared kernel's ring
 *   builder, taken here by calling the builder, and a key version of 0 with the reason its channel
 *   credentials module gives: exit code 1, that reason alone on stderr, nothing on stdout, no
 *   connection, and no output that holds the key.
 *
 *   The database is a loopback socket this suite opens: it counts the connections it receives and
 *   closes each one at once, so no server ever answers and a seed that did try to connect fails fast
 *   instead of waiting. Each run has a time limit below its case's own: past it the runner ends the
 *   seed with SIGTERM, which tsx passes on to the script it runs (SIGKILL would end tsx alone and
 *   leave the script running), and the case fails showing that the run was killed. Otherwise each
 *   case ends on the process's exit, never on a fixed time.
 * @layer infrastructure
 */

import { execFile } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { findMonorepoRoot } from "@packages/vitest-shared";
import { createEncryptionKeyRing } from "@shared/types/channelCredentialsCrypto.js";
import { afterEach, describe, it } from "vitest";

const REPO_ROOT = findMonorepoRoot(path.dirname(fileURLToPath(import.meta.url)));
const PRISMA_DIR = path.join(REPO_ROOT, "infra", "prisma");
const TSX_CLI = createRequire(path.join(PRISMA_DIR, "package.json")).resolve("tsx/cli");

/**
 * The entries of `infra/prisma` linked into a fixture as they are: the manifest, whose
 * `"type": "module"` makes the copy an ES module, and the directories the seed imports from.
 */
const LINKED_PRISMA_ENTRIES = ["package.json", "node_modules", "generated", "src"] as const;

/** The same entries without the generated client, as in a checkout that never generated it. */
const LINKED_PRISMA_ENTRIES_WITHOUT_CLIENT = LINKED_PRISMA_ENTRIES.filter(
  (entry) => entry !== "generated"
);

/** A level pino does not know, which a case sets only in the env file. */
const ENV_FILE_ONLY_LOG_LEVEL = "level-set-only-in-the-env-file";

/** The reason the seed's guard gives under a production environment. */
const PRODUCTION_REASON =
  'The development seed runs only when NODE_ENV is development or test, or is unset: NODE_ENV is "production".';

/** The outcome every production run must have, the sensor's count included. */
const REFUSED_RUN = {
  code: 1,
  killed: false,
  stdout: "",
  stderr: `${PRODUCTION_REASON}\n`,
  connections: 0,
} as const;

/** The outcome of a run under staging: the production run's, with a reason that names staging. */
const REFUSED_UNDER_STAGING_RUN = {
  ...REFUSED_RUN,
  stderr:
    'The development seed runs only when NODE_ENV is development or test, or is unset: NODE_ENV is "staging".\n',
} as const;

/** The reason the seed's password rule gives when `ADMIN_PASSWORD` is absent or blank. */
const ADMIN_PASSWORD_REASON =
  "The development seed creates an administrator and takes no default password: set ADMIN_PASSWORD in the environment or in the env file at the repository root.";

/** The outcome every run with no administrator password must have, the sensor's count included. */
const REFUSED_WITHOUT_ADMIN_PASSWORD_RUN = {
  code: 1,
  killed: false,
  stdout: "",
  stderr: `${ADMIN_PASSWORD_REASON}\n`,
  connections: 0,
} as const;

/** An env file that sets no variable, so it gives the seed no administrator password. */
const ENV_FILE_WITHOUT_ADMIN_PASSWORD = "";

/** How long one run of the seed may take before the runner ends it; below the case's own limit. */
const SEED_RUN_LIMIT_MS = 45_000;

/** How long a case may take: one run's limit and the suite's own work around it. */
const SEED_CASE_TIMEOUT_MS = 60_000;

const execFileAsync = promisify(execFile);

interface SeedRun {
  readonly code: number;
  /** True when the runner ended the seed: its time limit passed or its output overflowed. */
  readonly killed: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

interface DatabaseSensor {
  readonly url: string;
  readonly connections: () => number;
}

const servers: Server[] = [];
const fixtures: string[] = [];

/**
 * A loopback socket standing where the database would be: it records each connection and closes it
 * at once, so it never answers as a database does.
 */
async function openDatabaseSensor(): Promise<DatabaseSensor> {
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port was bound");
  return {
    url: `postgresql://seed-guard:unused@127.0.0.1:${String(address.port)}/seed_guard`,
    connections: () => connections,
  };
}

/** The variables the seed reads before it builds its client, with no `NODE_ENV`. */
function seedEnvironment(databaseUrl: string): Record<string, string> {
  return {
    DATABASE_URL: databaseUrl,
    PLATFORM_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  };
}

/** The same variables under a development `NODE_ENV`, with no `ADMIN_PASSWORD`. */
function developmentSeedEnvironment(databaseUrl: string): Record<string, string> {
  return { ...seedEnvironment(databaseUrl), NODE_ENV: "development" };
}

/** An env file that sets only an obviously fake administrator password. */
function envFileWithFakeAdminPassword(): string {
  return "ADMIN_PASSWORD=fake-seed-admin-password\n";
}

/**
 * A checkout of the seed of its own: a copy of `infra/prisma/seed.ts` at the same depth, the
 * entries of `infra/prisma` named by `linkedEntries` linked beside it, by default the real
 * `package.json`, `node_modules`, `generated` and `src`, and an env file at the root that holds
 * `envFileText`, by default only `NODE_ENV=production`. Returns the directory the seed runs from.
 */
function makeEnvFileFixture(
  envFileText = "NODE_ENV=production\n",
  linkedEntries: readonly string[] = LINKED_PRISMA_ENTRIES
): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "seed-env-file-")));
  fixtures.push(root);
  const prismaDir = path.join(root, "infra", "prisma");
  mkdirSync(prismaDir, { recursive: true });
  copyFileSync(path.join(PRISMA_DIR, "seed.ts"), path.join(prismaDir, "seed.ts"));
  for (const entry of linkedEntries) {
    symlinkSync(path.join(PRISMA_DIR, entry), path.join(prismaDir, entry));
  }
  writeFileSync(path.join(root, ".env"), envFileText);
  return prismaDir;
}

/**
 * Runs the seed as `pnpm db:seed` does, from `prismaDir`, with exactly the environment given, and
 * resolves on its exit. A run that outlives `SEED_RUN_LIMIT_MS` is ended with SIGTERM, the signal
 * tsx passes on to the script it runs, and comes back with `killed` set.
 */
async function runSeed(
  env: Record<string, string>,
  prismaDir: string = PRISMA_DIR
): Promise<SeedRun> {
  try {
    const { stdout, stderr } = await execFileAsync(
      process.execPath,
      [TSX_CLI, "--conditions", "development", "seed.ts"],
      { cwd: prismaDir, env, timeout: SEED_RUN_LIMIT_MS, killSignal: "SIGTERM" }
    );
    return { code: 0, killed: false, stdout, stderr };
  } catch (error: unknown) {
    const failure = error as {
      code?: number | string;
      killed?: boolean;
      stdout?: string;
      stderr?: string;
    };
    return {
      code: typeof failure.code === "number" ? failure.code : -1,
      killed: failure.killed === true,
      stdout: failure.stdout ?? "",
      stderr: failure.stderr ?? "",
    };
  }
}

/** Removes every fixture and closes every sensor the case made, whatever its result. */
async function releaseCaseResources(): Promise<void> {
  for (const fixture of fixtures.splice(0)) rmSync(fixture, { recursive: true, force: true });
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve)))
  );
}

describe("the development seed under a production environment", () => {
  afterEach(releaseCaseResources);

  it(
    "refuses to run, with the guard's reason and no connection, when NODE_ENV is production",
    async () => {
      const database = await openDatabaseSensor();

      const run = await runSeed({ ...seedEnvironment(database.url), NODE_ENV: "production" });

      assert.deepStrictEqual({ ...run, connections: database.connections() }, REFUSED_RUN);
    },
    SEED_CASE_TIMEOUT_MS
  );

  it(
    "refuses to run, with the guard's reason and no connection, when only the env file sets NODE_ENV to production",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture();

      const run = await runSeed(seedEnvironment(database.url), prismaDir);

      assert.deepStrictEqual({ ...run, connections: database.connections() }, REFUSED_RUN);
    },
    SEED_CASE_TIMEOUT_MS
  );

  it(
    "refuses to run, with the guard's reason and no connection, when the generated client cannot be loaded",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(undefined, LINKED_PRISMA_ENTRIES_WITHOUT_CLIENT);

      const run = await runSeed(seedEnvironment(database.url), prismaDir);

      assert.deepStrictEqual({ ...run, connections: database.connections() }, REFUSED_RUN);
    },
    SEED_CASE_TIMEOUT_MS
  );
});

describe("the development seed under an environment other than development or test", () => {
  afterEach(releaseCaseResources);

  it(
    "refuses to run, with a reason naming the value and no connection, when NODE_ENV is staging",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(
        ENV_FILE_WITHOUT_ADMIN_PASSWORD,
        LINKED_PRISMA_ENTRIES_WITHOUT_CLIENT
      );

      const run = await runSeed(
        { ...seedEnvironment(database.url), NODE_ENV: "staging" },
        prismaDir
      );

      assert.deepStrictEqual(
        { ...run, connections: database.connections() },
        REFUSED_UNDER_STAGING_RUN
      );
    },
    SEED_CASE_TIMEOUT_MS
  );
});

describe("the development seed without an administrator password", () => {
  afterEach(releaseCaseResources);

  it(
    "refuses to run, with the password reason and no connection, when ADMIN_PASSWORD is absent under a development environment",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(ENV_FILE_WITHOUT_ADMIN_PASSWORD);

      const run = await runSeed(developmentSeedEnvironment(database.url), prismaDir);

      assert.deepStrictEqual(
        { ...run, connections: database.connections() },
        REFUSED_WITHOUT_ADMIN_PASSWORD_RUN
      );
    },
    SEED_CASE_TIMEOUT_MS
  );

  it(
    "does not refuse, and opens a connection, when only the env file sets ADMIN_PASSWORD under a development environment",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(envFileWithFakeAdminPassword());

      const run = await runSeed(developmentSeedEnvironment(database.url), prismaDir);

      // Past both rules the seed goes on to the database: the sensor receives a connection, and the
      // run never ends with the password rule's reason. How the database client then fails against
      // a server that answers nothing, how often it retries and how long it takes are not this
      // case's to pin, so neither the exit code nor the time limit is asserted.
      assert.deepStrictEqual(
        {
          refusedForPassword: run.stderr.includes(ADMIN_PASSWORD_REASON),
          reachedTheDatabase: database.connections() >= 1,
        },
        { refusedForPassword: false, reachedTheDatabase: true }
      );
    },
    SEED_CASE_TIMEOUT_MS
  );
});

describe("the development seed's logger", () => {
  afterEach(releaseCaseResources);

  it(
    "is built with the LOG_LEVEL only the env file sets, before any connection is opened",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(
        `${envFileWithFakeAdminPassword()}LOG_LEVEL=${ENV_FILE_ONLY_LOG_LEVEL}\n`
      );

      const run = await runSeed(developmentSeedEnvironment(database.url), prismaDir);

      assert.deepStrictEqual(
        {
          code: run.code,
          killed: run.killed,
          stdout: run.stdout,
          refusedTheLevel: run.stderr.includes(ENV_FILE_ONLY_LOG_LEVEL),
          connections: database.connections(),
        },
        { code: 1, killed: false, stdout: "", refusedTheLevel: true, connections: 0 }
      );
    },
    SEED_CASE_TIMEOUT_MS
  );
});

/** The module under `src` through which the seed reaches the shared cipher. */
const CHANNEL_CREDENTIALS_MODULE = "seedChannelCredentials.ts";

/** What a fixture's copy of that module holds: it throws as soon as it is loaded. */
const THROWING_MODULE_TEXT =
  'throw new Error("the seed loaded its channel credentials module before its guard ran");\n';

/**
 * A checkout of the seed from `makeEnvFileFixture`, with `src` left out of its links and built
 * here instead: every entry of `infra/prisma/src` linked as it is, but the channel credentials
 * module, written as a copy that throws when it is loaded. Its env file holds only
 * `NODE_ENV=production`. Returns the directory the seed runs from.
 */
function makeFixtureWithThrowingCredentialsModule(): string {
  const prismaDir = makeEnvFileFixture(
    undefined,
    LINKED_PRISMA_ENTRIES.filter((entry) => entry !== "src")
  );
  const sourceDir = path.join(prismaDir, "src");
  mkdirSync(sourceDir);
  for (const entry of readdirSync(path.join(PRISMA_DIR, "src"))) {
    if (entry === CHANNEL_CREDENTIALS_MODULE) continue;
    symlinkSync(path.join(PRISMA_DIR, "src", entry), path.join(sourceDir, entry));
  }
  writeFileSync(path.join(sourceDir, CHANNEL_CREDENTIALS_MODULE), THROWING_MODULE_TEXT);
  return prismaDir;
}

describe("the development seed's channel credentials module under a production environment", () => {
  afterEach(releaseCaseResources);

  it(
    "refuses to run, with the guard's reason and no connection, when the channel credentials module throws as it is loaded",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeFixtureWithThrowingCredentialsModule();

      const run = await runSeed(
        { ...seedEnvironment(database.url), NODE_ENV: "production" },
        prismaDir
      );

      assert.deepStrictEqual({ ...run, connections: database.connections() }, REFUSED_RUN);
    },
    SEED_CASE_TIMEOUT_MS
  );
});

/** A key that decodes to 16 bytes, which the seed refuses, and one that decodes to 32. */
const SHORT_KEY = Buffer.alloc(16, 0x5a).toString("base64");
const WELL_FORMED_KEY = Buffer.alloc(32, 0x5a).toString("base64");

/**
 * What the shared kernel's ring builder says when it refuses `key` as the active key, taken by
 * calling it, so this suite holds no copy of the kernel's wording.
 */
function kernelRefusalOf(key: string): string {
  try {
    createEncryptionKeyRing({ activeKeyBase64: key, activeVersion: 1, priorKeys: new Map() });
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  return assert.fail("the kernel's ring builder accepted a key this case expects it to refuse");
}

/** The reason the seed gives for a key version that is not an integer of 1 or more. */
const KEY_VERSION_REASON =
  "The development seed stamps channel credentials with PLATFORM_ENCRYPTION_KEY_VERSION, which must be an integer of 1 or more, or unset for the first version.";

/**
 * The outcome of a run outside production that the seed refuses with `reason`: exit code 1, the
 * reason alone on stderr, nothing on stdout, no connection, and no output that holds the key.
 */
function refusedForKeyRun(reason: string): Record<string, unknown> {
  return {
    code: 1,
    killed: false,
    stdout: "",
    stderr: `${reason}\n`,
    connections: 0,
    outputHoldsTheKey: false,
  };
}

describe("the development seed's key and key version outside production", () => {
  afterEach(releaseCaseResources);

  it(
    "refuses to run, with the kernel's message for the key, no connection and no output holding the key, when the key does not decode to 32 bytes",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(envFileWithFakeAdminPassword());

      const run = await runSeed(
        { ...developmentSeedEnvironment(database.url), PLATFORM_ENCRYPTION_KEY: SHORT_KEY },
        prismaDir
      );

      assert.deepStrictEqual(
        {
          ...run,
          connections: database.connections(),
          outputHoldsTheKey: `${run.stdout}${run.stderr}`.includes(SHORT_KEY),
        },
        refusedForKeyRun(kernelRefusalOf(SHORT_KEY))
      );
    },
    SEED_CASE_TIMEOUT_MS
  );

  it(
    "refuses to run, with the version's reason, no connection and no output holding the key, when the key version is 0",
    async () => {
      const database = await openDatabaseSensor();
      const prismaDir = makeEnvFileFixture(envFileWithFakeAdminPassword());

      const run = await runSeed(
        {
          ...developmentSeedEnvironment(database.url),
          PLATFORM_ENCRYPTION_KEY: WELL_FORMED_KEY,
          PLATFORM_ENCRYPTION_KEY_VERSION: "0",
        },
        prismaDir
      );

      assert.deepStrictEqual(
        {
          ...run,
          connections: database.connections(),
          outputHoldsTheKey: `${run.stdout}${run.stderr}`.includes(WELL_FORMED_KEY),
        },
        refusedForKeyRun(KEY_VERSION_REASON)
      );
    },
    SEED_CASE_TIMEOUT_MS
  );
});
