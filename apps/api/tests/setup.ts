/**
 * @file setup.ts
 * @description Setup of `publish.flow.integration.test.ts`, which runs under node:test: one
 *   repository adapter and one `publish` queue adapter per process, both answering before a test
 *   starts. Its progress lines go to stderr, never stdout (DEF-83).
 * @layer infrastructure
 */
import { existsSync } from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createPrismaRepoAdapter } from "@adapters/db-prisma";
import { createBullMQQueueAdapter } from "@adapters/queue-bullmq";
import { createRedisConnection } from "../src/lib/redis.js";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";
import { findMonorepoRoot } from "@packages/vitest-shared";

/**
 * The client behind the repository adapter the publish flow drives. The flow proves the publish
 * path's behaviour, not the role it runs as; the role is proved on the application channel by the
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
 * @description Returns the adapters the flow's tests share, creating them on the first call of the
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
