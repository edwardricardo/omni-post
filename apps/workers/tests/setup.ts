/**
 * @file setup.ts
 * @description Test utilities, data factories, and mock dependency factories
 *              for PublishHandler unit tests.
 * @layer infrastructure
 */
import client from "prom-client";
import pino from "pino";
import type {
  CanonicalPost,
  Result,
  Thread,
  Tweet,
  ThreadPlan,
  ThreadReceipt,
  RenderedContent,
  RenderedPost,
  RenderError,
  PublishError,
  TweetStatus,
} from "@shared/types";
import type { PublishReceipt } from "@ports/core";
import { WorkerMetrics } from "../src/metrics/workerMetrics.js";
import type {
  PublishRepo,
  PublishProvider,
  PublishInstrumentation,
  DatabaseInstrumentation,
  BusinessKPITracker,
  PublishHandlerDeps,
} from "../src/publishHandler.js";

// ---------- Data Factories ----------

const NOW = new Date("2026-03-02T12:00:00Z");

/**
 * @description Builds a canonical post: `post-001` of `project-001`, in Spanish, with a body.
 * @param overrides - Fields that replace the defaults.
 * @returns The post.
 */
export function createTestPost(overrides?: Partial<CanonicalPost>): CanonicalPost {
  return {
    id: "post-001",
    projectId: "project-001",
    locale: "es",
    body: "Test post body",
    ...overrides,
  };
}

/**
 * @description Builds a thread record: `thread-001` of `post-001`, AUTO strategy, no tweets.
 * @param overrides - Fields that replace the defaults.
 * @returns The thread.
 */
export function createTestThread(overrides?: Partial<Thread>): Thread {
  return {
    id: "thread-001",
    postId: "post-001",
    strategy: "AUTO",
    tweets: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/**
 * @description Builds a tweet record: `tweet-001`, first of `thread-001`, still PENDING.
 * @param overrides - Fields that replace the defaults.
 * @returns The tweet.
 */
export function createTestTweet(overrides?: Partial<Tweet>): Tweet {
  return {
    id: "tweet-001",
    threadId: "thread-001",
    sequenceNumber: 1,
    content: "Tweet content",
    status: "PENDING" as TweetStatus,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

/**
 * @description Builds a thread plan of two tweets, AUTO strategy, that needs threading.
 * @param overrides - Fields that replace the defaults.
 * @returns The plan.
 */
export function createTestThreadPlan(overrides?: Partial<ThreadPlan>): ThreadPlan {
  return {
    strategy: "AUTO",
    tweets: [
      { sequence: 1, text: "Tweet 1", estimatedChars: 7 },
      { sequence: 2, text: "Tweet 2", estimatedChars: 7 },
    ],
    totalChars: 14,
    estimatedReach: 100,
    needsThreading: true,
    ...overrides,
  };
}

/**
 * @description Builds a rendered single post with a body.
 * @param overrides - Fields that replace the defaults.
 * @returns The rendered post.
 */
export function createTestRenderedPost(overrides?: Partial<RenderedPost>): RenderedPost {
  return {
    body: "Rendered post body",
    ...overrides,
  };
}

/**
 * @description Builds the receipt a provider answers for a published post on X.
 * @param overrides - Fields that replace the defaults.
 * @returns The receipt.
 */
export function createTestPublishReceipt(overrides?: Partial<PublishReceipt>): PublishReceipt {
  return {
    providerPostId: "x-post-12345",
    url: "https://x.com/user/status/12345",
    publishedAt: NOW,
    ...overrides,
  };
}

/**
 * @description Builds the receipt a provider answers for a published thread of two tweets.
 * @param overrides - Fields that replace the defaults.
 * @returns The receipt.
 */
export function createTestThreadReceipt(overrides?: Partial<ThreadReceipt>): ThreadReceipt {
  return {
    threadId: "thread-001",
    tweets: [
      {
        sequence: 1,
        providerTweetId: "x-tweet-001",
        url: "https://x.com/user/status/001",
        publishedAt: NOW,
      },
      {
        sequence: 2,
        providerTweetId: "x-tweet-002",
        url: "https://x.com/user/status/002",
        publishedAt: NOW,
      },
    ],
    totalTweets: 2,
    ...overrides,
  };
}

// ---------- Mock Factories ----------

/**
 * @description Builds a publish repository whose every method succeeds: no prior log, the test
 *              post, the test thread with no tweets, and the test tweet for each write.
 * @returns The repository.
 */
export function createMockRepo(): PublishRepo {
  return {
    logPublish: async () => ({ ok: true, value: {} }) as Result<unknown, string>,
    getLogByDedupeKey: async () =>
      ({ ok: true, value: null }) as Result<{ status: string } | null, string>,
    getPostById: async () =>
      ({ ok: true, value: createTestPost() }) as Result<CanonicalPost, string>,
    createThread: async () => ({ ok: true, value: createTestThread() }) as Result<Thread, string>,
    getThreadByPostId: async () =>
      ({ ok: true, value: createTestThread() }) as Result<Thread | null, string>,
    getTweetsByThread: async () => ({ ok: true, value: [] }) as Result<Tweet[], string>,
    createTweet: async () => ({ ok: true, value: createTestTweet() }) as Result<Tweet, string>,
    updateTweet: async () => ({ ok: true, value: createTestTweet() }) as Result<Tweet, string>,
  };
}

/**
 * @description Builds a provider that renders every post as a single post and publishes posts
 *              and threads with the test receipts.
 * @returns The provider.
 */
export function createMockProvider(): PublishProvider {
  return {
    publish: async () =>
      ({
        ok: true,
        value: createTestPublishReceipt(),
      }) as Result<PublishReceipt, PublishError>,
    publishThread: async () =>
      ({
        ok: true,
        value: createTestThreadReceipt(),
      }) as Result<ThreadReceipt, PublishError>,
    render: () =>
      ({
        ok: true,
        value: {
          type: "single" as const,
          content: createTestRenderedPost(),
        },
      }) as Result<RenderedContent, RenderError>,
  };
}

/**
 * @description Builds a publishing instrumentation that runs each instrumented function with a
 *              span that records nothing.
 * @returns The instrumentation.
 */
export function createMockInstrumentation(): PublishInstrumentation {
  return {
    instrumentPublishing: async (
      _name: string,
      _provider: string,
      _channelId: string,
      _type: string,
      fn: (span: { setAttributes: (attrs: Record<string, string>) => void }) => Promise<unknown>,
      _metadata?: Record<string, string>
    ) => {
      return await fn({ setAttributes: () => {} });
    },
    instrumentProviderAPI: async (
      _provider: string,
      _operation: string,
      _method: string,
      fn: (span: { setAttributes: (attrs: Record<string, string>) => void }) => Promise<unknown>
    ) => {
      return await fn({ setAttributes: () => {} });
    },
  };
}

/**
 * @description Builds a database instrumentation that runs each query as given.
 * @returns The instrumentation.
 */
export function createMockDatabaseInstrumentation(): DatabaseInstrumentation {
  return {
    instrumentQuery: async (_operation: string, _table: string, fn: () => Promise<unknown>) => {
      return await fn();
    },
  };
}

/**
 * @description Builds a business KPI tracker that records nothing.
 * @returns The tracker.
 */
export function createMockBusinessKPITracker(): BusinessKPITracker {
  return {
    trackContentPublication: () => {},
  };
}

/**
 * @description Builds a pino logger at the silent level.
 * @returns The logger.
 */
export function createSilentLogger(): pino.Logger {
  return pino({ level: "silent" });
}

/**
 * @description Creates a fresh WorkerMetrics instance with an isolated registry.
 *              Each test gets its own registry to avoid metric name collisions.
 * @returns The metrics, over a registry of their own.
 */
export function createTestWorkerMetrics(): WorkerMetrics {
  const registry = new client.Registry();
  return new WorkerMetrics(registry);
}

/**
 * @description Creates a provider registry with the mock provider registered under "x".
 *              Tests that need to override individual provider methods can do so via
 *              `deps.providerRegistry.x`.
 * @returns The registry.
 */
export function createMockProviderRegistry(): Record<string, PublishProvider> {
  return {
    x: createMockProvider(),
  };
}

/**
 * @description Creates a complete set of mock dependencies for PublishHandler. Its credential
 *              resolver answers the same test token for every channel and tenant.
 * @param overrides - Dependencies that replace the defaults.
 * @returns The dependencies.
 */
export function createTestDeps(overrides?: Partial<PublishHandlerDeps>): PublishHandlerDeps {
  return {
    repo: createMockRepo(),
    providerRegistry: createMockProviderRegistry(),
    credentialResolver: {
      resolve: async () => ({ ok: true, value: { accessToken: "test-token" } }),
    },
    workerMetrics: createTestWorkerMetrics(),
    logger: createSilentLogger(),
    instrumentation: createMockInstrumentation(),
    databaseInstrumentation: createMockDatabaseInstrumentation(),
    businessKPITracker: createMockBusinessKPITracker(),
    ...overrides,
  };
}
