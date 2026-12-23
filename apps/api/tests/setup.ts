/**
 * @file setup.ts
 * @description Shared setup of the `*.flow.integration.test.ts` suites, which run under node:test:
 *   one repository adapter and one `publish` queue adapter per process, a seeded live post,
 *   and the per-test cleanup.
 *   Its progress lines go to stderr, never stdout (DEF-83).
 * @layer infrastructure
 */
import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createPrismaRepoAdapter } from "@adapters/db-prisma";
import { createBullMQQueueAdapter } from "@adapters/queue-bullmq";
import { createRedisConnection } from "../src/lib/redis.js";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";
import {
  insertAccount,
  insertPost,
  insertPostContent,
  insertProject,
  readTrioTenantColumns,
} from "./integration/helpers/postTrioFixtures.js";
import { findMonorepoRoot } from "@packages/vitest-shared";

/**
 * Fixture AND subject channel for the shared publish-flow setup: it plants the account,
 * project and channel a suite starts from, and it is also the client behind the repository
 * adapter the flow then drives. The flow suites prove the publish path's behaviour, not the
 * role it runs as; the role is proved on the application channel by the
 * `integration:tenant-isolation` batch, `publishWorkerTenantIsolation.integration.test.ts` included.
 */
const prisma = createSeedPrismaClient();

// Load the root .env.test when it exists (the integration tier exports it first; this is the fallback).
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envPath = path.join(findMonorepoRoot(__dirname), ".env.test");
if (existsSync(envPath)) process.loadEnvFile(envPath);

// Every progress line below goes to stderr on purpose: in a node:test child, stdout
// is the runner's message channel, and a non-ASCII line written right after a frame is misread
// as the next frame's length, failing a file whose tests passed (DEF-83).

// Test configuration
export const TEST_CONFIG = {
  dbTimeout: parseInt(process.env.DB_TIMEOUT || "5000"),
};

// Global test instances
let globalRepo: ReturnType<typeof createPrismaRepoAdapter> | null = null;
let globalQueue: ReturnType<typeof createBullMQQueueAdapter> | null = null;

export interface TestContext {
  repo: ReturnType<typeof createPrismaRepoAdapter>;
  queue: ReturnType<typeof createBullMQQueueAdapter>;
}

/**
 * @description Returns the adapters the flow suites share, creating them on the first call of the
 *   process: a Prisma repository adapter over the seed client, and a BullMQ adapter for the
 *   `publish` queue on a Redis connection created here. Every call then waits, for at most
 *   `TEST_CONFIG.dbTimeout`, on the queue's `health()` and the repository's `ping()`. A ping that
 *   answers `err` fails the setup; the `Result` of `health()` is not inspected, so on the queue's
 *   side only a rejection or the timeout does. On a failure both adapters are dropped without
 *   being closed, so the next call creates new ones, and the error is rethrown.
 * @returns The shared repository and queue adapters.
 */
export async function setupTest(): Promise<TestContext> {
  try {
    // Create adapters if they don't exist
    if (!globalRepo) {
      console.error("Creating Prisma repo adapter...");
      globalRepo = createPrismaRepoAdapter({ prisma });
      if (!globalRepo) {
        throw new Error("Failed to create Prisma repo adapter - returned null");
      }
      console.error("✓ Prisma repo adapter created");
    }

    if (!globalQueue) {
      console.error("Creating BullMQ queue adapter...");
      // The adapter no longer self-constructs a connection (composition-root-
      // owned in production); the test owns and injects the socket.
      globalQueue = createBullMQQueueAdapter({
        queueName: "publish",
        connection: createRedisConnection(),
      });
      if (!globalQueue) {
        throw new Error("Failed to create BullMQ queue adapter - returned null");
      }
      console.error("✓ BullMQ queue adapter created");
    }

    // Verify repo has required methods
    if (!globalRepo.getPostById) {
      throw new Error("Repo adapter missing getPostById method");
    }

    // Test connections with timeout
    console.error("Testing connections...");
    const healthCheckPromise = Promise.all([
      globalQueue.health(),
      globalRepo.ping().then((ping) => {
        if (!ping.ok) throw new Error(`The database did not answer the ping: ${ping.error}`);
      }),
    ]);

    const _healthResults = await Promise.race([
      healthCheckPromise,
      new Promise((_, reject) =>
        (() => {
          const t = setTimeout(
            () => reject(new Error("Health check timeout")),
            TEST_CONFIG.dbTimeout
          );
          t.unref();
          return t;
        })()
      ),
    ]);

    console.error("✓ Test setup completed - DB/Redis connections verified");

    const context = {
      repo: globalRepo,
      queue: globalQueue,
    };

    // Verify context is valid before returning
    if (!context.repo) {
      throw new Error("Context repo is null after setup");
    }
    if (!context.repo.getPostById) {
      throw new Error("Context repo missing getPostById method");
    }

    console.error("✓ Context validated with repo and queue");
    return context;
  } catch (error) {
    console.error("✗ Test setup failed:", error);
    // Reset global adapters on failure
    globalRepo = null;
    globalQueue = null;
    throw error;
  }
}

/**
 * @description Plants a live post, with one content row, in a project and an account of its own,
 *   through the seed client.
 * @param tag - Names the account and the project.
 * @param body - The body of the post's content.
 * @returns The ids of the account, the project and the post, for the assertions and the cleanup.
 */
export async function seedLivePost(
  tag: string,
  body: string
): Promise<{ accountId: string; projectId: string; postId: string }> {
  const columns = await readTrioTenantColumns(prisma);
  const accountId = await insertAccount(prisma, { tag });
  const projectId = await insertProject(prisma, { accountId, name: `${tag}-project` });
  const postId = await insertPost(prisma, columns, { projectId, accountId });
  await insertPostContent(prisma, columns, { postId, accountId, body, locale: "es" });
  return { accountId, projectId, postId };
}

/**
 * @description Per-test teardown, which releases nothing: the shared adapters stay open until
 *   the process ends, and the call only logs to stderr.
 */
export async function teardownTest(): Promise<void> {
  try {
    // Only do light cleanup between tests - don't reset global variables
    console.error("✓ Test cleanup completed");
  } catch (error) {
    console.warn("Test cleanup warning:", error);
  }
}

/**
 * @description Builds the `afterEach` callback of a flow suite. When `getCtx` returns a context,
 *   the callback deletes every recorded project, whose posts the database deletes with it, and
 *   then every account through the seed client, ignoring a deletion that throws, empties the two
 *   lists, and calls `teardownTest`. With no context it does nothing and leaves the lists as
 *   they are.
 *
 * Usage:
 * ```ts
 * afterEach(makeFlowCleanup(
 *   () => ctx,
 *   createdProjects, createdAccounts,
 * ));
 * ```
 * @param getCtx - Reads the suite's current context; `undefined` before its setup ran.
 * @param createdProjects - Ids of the projects the test created; the callback empties it.
 * @param createdAccounts - Ids of the accounts the test created; the callback empties it.
 * @returns The callback to pass to `afterEach`.
 */
export function makeFlowCleanup(
  getCtx: () => TestContext | undefined,
  createdProjects: string[],
  createdAccounts: string[]
): () => Promise<void> {
  return async () => {
    const ctx = getCtx();

    if (ctx) {
      for (const projectId of createdProjects) {
        try {
          await prisma.project.delete({ where: { id: projectId } });
        } catch {
          // Ignore cleanup errors
        }
      }
      createdProjects.length = 0;

      for (const accountId of createdAccounts) {
        try {
          await prisma.account.delete({ where: { id: accountId } });
        } catch {
          // Ignore cleanup errors
        }
      }
      createdAccounts.length = 0;

      await teardownTest();
    }
  };
}
