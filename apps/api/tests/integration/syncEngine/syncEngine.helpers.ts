/**
 * Shared test helpers for SyncEngine test suites.
 *
 * Provides shared Prisma + Redis connections, mock EventService, and
 * setup/teardown utilities so every test file can initialize its own
 * isolated SyncEngine instance without duplicating infrastructure code.
 *
 * @file syncEngine.helpers.ts
 * @description Test helpers for sync engine helpers
 * @layer infrastructure
 */

import { Redis } from "ioredis";
import { ContentSynchronizer } from "../../../src/orchestration/ContentSynchronizer.js";
import { ContentVersionManager } from "../../../src/content/ContentVersionManager.js";
import { SyncEngine } from "../../../src/content/SyncEngine.js";
import { createSeedPrismaClient } from "../helpers/seedPrismaClient.js";

// ---------------------------------------------------------------------------
// Prevent blocking xreadgroup BLOCK 1000 loop during tests.
// Tests validate sync logic (channels, transactions, conflicts, metrics),
// not the Redis stream processor loop which blocks 1s per iteration.
// startRealtimeProcessors is protected but reachable on the prototype.
// ---------------------------------------------------------------------------
(SyncEngine.prototype as any).startRealtimeProcessors = function () {
  // no-op: avoids setImmediate + xreadgroup blocking loop in tests
};

// ---------------------------------------------------------------------------
// Shared infrastructure (one connection pool for all test files)
// ---------------------------------------------------------------------------

export const mockPrisma = createSeedPrismaClient();

// Connects the way every other integration suite does: from REDIS_URL, the one variable the
// test and the development environments both carry. REDIS_HOST and REDIS_PORT are optional and
// empty there, so a client built from them would reach an unauthenticated localhost.
const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";

export const mockRedis = new Redis(REDIS_URL, {
  maxRetriesPerRequest: null,
  lazyConnect: true,
  enableOfflineQueue: false,
  retryStrategy: () => null, // Don't reconnect after disconnect — prevents hanging process
});

// Mock EventService to avoid RedisEventPublisher timer/connection leaks
export const mockEventService = {
  publishEvent: async () => ({ ok: true, value: undefined }),
  registerHandler: () => {},
  shutdown: async () => {},
} as any;

// ---------------------------------------------------------------------------
// State shared across test files (mutated by setup / teardown)
// ---------------------------------------------------------------------------

export let synchronizer: ContentSynchronizer;
export let versionManager: ContentVersionManager;
export let servicesAvailable = false;

export let testAccountId: string;
export let testProjectId: string;
export let testPostId: string;

// ---------------------------------------------------------------------------
// Setup / teardown helpers
// ---------------------------------------------------------------------------

/**
 * @description Connects to Redis and PostgreSQL and seeds the account, project, post and post
 *   content the suites read. Call from `before()` in each test file.
 * @returns True when both services are available, false otherwise
 */
export async function setupSyncEngineInfra(): Promise<boolean> {
  // Connect to Redis
  try {
    await mockRedis.connect();
  } catch {
    return false;
  }

  // Check Prisma connectivity
  try {
    await mockPrisma.$connect();
  } catch {
    return false;
  }

  servicesAvailable = true;

  // Initialize shared dependencies (using mockEventService to avoid timer leaks)
  synchronizer = new ContentSynchronizer({
    prisma: mockPrisma,
    redis: mockRedis,
    eventService: mockEventService,
  });

  versionManager = new ContentVersionManager({
    prisma: mockPrisma,
    redis: mockRedis,
    eventService: mockEventService,
  });

  // Seed test account
  const account = await mockPrisma.account.create({
    data: {
      name: "SyncEngine Test Account",
      email: `syncengine-${Date.now()}@test.com`,
    },
  });
  testAccountId = account.id;

  // Seed test project
  const project = await mockPrisma.project.create({
    data: {
      name: "SyncEngine Test Project",
      accountId: testAccountId,
    },
  });
  testProjectId = project.id;

  // Seed test post
  const post = await mockPrisma.post.create({
    data: {
      projectId: testProjectId,
      accountId: testAccountId,
      status: "DRAFT",
    },
  });
  testPostId = post.id;

  // Seed post content — tenant inherited from the post it belongs to.
  await mockPrisma.postContent.create({
    data: {
      postId: testPostId,
      accountId: post.accountId,
      body: "Test sync content",
      locale: "en",
    },
  });

  return true;
}

/**
 * @description Removes the seeded test data and closes all connections. Call from `after()` in
 *   each test file — only the LAST file should call this. Because node:test runs each file in its
 *   own process (when using --test-concurrency > 1), every file gets its own module instance, so
 *   each file independently owns the seeded rows and must clean them up.
 * @param currentSyncEngine - The engine the file built, shut down first when given
 */
export async function teardownSyncEngineInfra(currentSyncEngine?: any): Promise<void> {
  // Shutting the engine down unregisters its metrics task from the background scheduler.
  if (currentSyncEngine) {
    try {
      await currentSyncEngine.shutdown();
    } catch {
      /* ignore */
    }
  }

  if (servicesAvailable) {
    try {
      await mockPrisma.postContent.deleteMany({ where: { postId: testPostId } });
      await mockPrisma.post.deleteMany({ where: { id: testPostId } });
      await mockPrisma.project.deleteMany({ where: { id: testProjectId } });
      await mockPrisma.account.deleteMany({ where: { id: testAccountId } });
    } catch {
      /* ignore cleanup errors */
    }
  }

  // Each owner closes its own handle and nothing else is touched: a blanket unref
  // reaches handles this file does not own — in a vitest fork, the IPC channel.
  await mockPrisma.$disconnect();
  mockRedis.disconnect();
}

/**
 * @description Clears the Redis `sync:*` keys and shuts down a previous engine when one is
 *   given. Call from `beforeEach()` in each test file.
 * @param previousEngine - The engine the previous test built
 */
export async function resetSyncEngineState(previousEngine?: any): Promise<void> {
  if (!servicesAvailable) return;

  // Shutting the engine down unregisters its metrics task from the background scheduler.
  if (previousEngine) {
    try {
      await previousEngine.shutdown();
    } catch {
      /* ignore */
    }
  }

  // Clear Redis sync keys
  const keys = await mockRedis.keys("sync:*");
  if (keys.length > 0) {
    await mockRedis.del(...keys);
  }
}

// ---------------------------------------------------------------------------
// Test utility helpers
// ---------------------------------------------------------------------------

/**
 * @description Skips a test when PostgreSQL or Redis is unavailable.
 * @param t - The node:test context of the test
 * @returns True when the test was skipped
 */
export const skipIfUnavailable = (t: any): boolean => {
  if (!servicesAvailable) {
    t.skip("PostgreSQL/Redis not available");
    return true;
  }
  return false;
};
