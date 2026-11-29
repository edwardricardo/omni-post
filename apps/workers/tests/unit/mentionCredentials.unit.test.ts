/**
 * @file mentionCredentials.unit.test.ts
 * @description Unit tests for the credential step the mention jobs share,
 *   `resolveMentionCredentials`, over the workers' real `CredentialResolver` and a double of its
 *   repository. Only credentials that are not found mark the channel for reconnection, through the
 *   auth-failure recorder and with the job's tenant, and the step rejects with the not-found failure
 *   whatever the recorder's helper does. An unreadable envelope, a lookup that named no tenant, a
 *   failed lookup and a registered code the step does not know mark nothing: the step rejects with
 *   the registered error, counts it under a reason of a closed set and logs it once. And the worker
 *   still refuses to start on a malformed key, before it opens a connection or a queue worker. The
 *   env module is the real one with its key fields pinned, a malformed active key under version 1
 *   and no prior key, so no case depends on the key material of the test environment.
 * @layer infrastructure
 */

import { describe, it, beforeEach, vi, expect } from "vitest";
import { Worker } from "bullmq";
import { Redis } from "ioredis";
import {
  COMMON_ERRORS,
  CREDENTIALS_ERRORS,
  RegisteredError,
  err,
  ok,
  type Result,
} from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import {
  resolveMentionCredentials,
  startMentionIngestWorker,
} from "../../src/mentionIngestWorker.js";
import { handleProviderAuthError } from "../../src/lib/handleProviderAuthError.js";
import { mentionCredentialsFailed } from "../../src/metrics/mentionIngestMetrics.js";
import { CredentialResolver } from "../../src/services/CredentialResolver.js";
import { ChannelAuthFailureRecorder } from "../../src/services/ChannelAuthFailureRecorder.js";

// The module builds its logger at load, so the double lives in the hoisted scope.
const { workerLogger, malformedKey } = vi.hoisted(() => ({
  workerLogger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  // Twelve bytes once decoded: a key the ring refuses by its length.
  malformedKey: Buffer.from("not-32-bytes").toString("base64"),
}));

vi.mock("@observability/logger", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@observability/logger")>();
  return { ...actual, createLogger: () => workerLogger };
});

vi.mock("../../src/config/env.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/config/env.js")>();
  return {
    env: {
      ...actual.env,
      PLATFORM_ENCRYPTION_KEY: malformedKey,
      PLATFORM_ENCRYPTION_KEY_VERSION: 1,
      PLATFORM_ENCRYPTION_KEY_V1: undefined,
      PLATFORM_ENCRYPTION_KEY_V2: undefined,
      PLATFORM_ENCRYPTION_KEY_V3: undefined,
    },
  };
});

// The real helper answers every case but one, which makes it resolve to show that the step
// rejects on its own.
vi.mock("../../src/lib/handleProviderAuthError.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/lib/handleProviderAuthError.js")>();
  return { handleProviderAuthError: vi.fn(actual.handleProviderAuthError) };
});

vi.mock("../../src/container/workerContainer.js", () => ({
  verifyDatabaseAuth: vi.fn(async () => undefined),
}));

// The module builds every provider's adapter at load, and the X adapter's client opens a Redis
// client of its own; no case here reaches a provider, so each factory answers an empty adapter.
vi.mock("@providers/x", () => ({ createXAdapter: () => ({}) }));
vi.mock("@providers/instagram", () => ({ createInstagramAdapter: () => ({}) }));
vi.mock("@providers/facebook", () => ({ createFacebookAdapter: () => ({}) }));
vi.mock("@providers/youtube", () => ({ createYouTubeAdapter: () => ({}) }));
vi.mock("@providers/tiktok", () => ({ createTikTokAdapter: () => ({}) }));
vi.mock("@providers/snapchat", () => ({ createSnapchatAdapter: () => ({}) }));
vi.mock("@providers/telegram", () => ({ createTelegramAdapter: () => ({}) }));
vi.mock("@providers/pinterest", () => ({ createPinterestAdapter: () => ({}) }));
vi.mock("@providers/linkedin", () => ({ createLinkedInAdapter: () => ({}) }));
vi.mock("@providers/bluesky", () => ({ createBlueskyAdapter: () => ({}) }));

vi.mock("bullmq", async (importOriginal) => ({
  ...(await importOriginal<typeof import("bullmq")>()),
  Worker: vi.fn(),
}));

vi.mock("ioredis", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ioredis")>()),
  Redis: vi.fn(),
}));

const CHANNEL_ID = "ch-mention";
const ACCOUNT_ID = "acct-mention";
const PROVIDER_NAME = "x";
/** The id the queue gave the job, which names it in the worker's log line. */
const JOB_ID = "mention-fetch-x-1890";

/** The calls the resolver's repository double received, by ids and tenant. */
interface RepositoryCall {
  ids: string[];
  accountId: string;
}

/**
 * The step's dependencies: the real resolver over a repository that answers `answer`, and the real
 * recorder with its `record` replaced, so no case reaches a database.
 */
function arrangeLookup(
  answer: Result<Array<{ id: string; credentials: unknown }>, RegisteredError>
) {
  const repositoryCalls: RepositoryCall[] = [];
  const credentialResolver = new CredentialResolver({
    getChannelsByIds: async (ids: string[], accountId: string) => {
      repositoryCalls.push({ ids, accountId });
      return answer;
    },
  });
  const authFailureRecorder = new ChannelAuthFailureRecorder({ prisma: {} as PrismaClient });
  const record = vi.spyOn(authFailureRecorder, "record").mockResolvedValue(undefined);
  return { deps: { credentialResolver, authFailureRecorder }, record, repositoryCalls };
}

/** What the failure counter holds, by reason. */
async function readCredentialsFailed(): Promise<
  Array<{ labels: Record<string, string | number>; value: number }>
> {
  const snapshot = await mentionCredentialsFailed.get();
  return snapshot.values.map(({ labels, value }) => ({ labels, value }));
}

/** Each failure that marks nothing, with the reason it is counted under and a job kind. */
const FAILURES_THAT_MARK_NOTHING = [
  {
    failure: RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE, { keyVersion: 7 }),
    reason: "unreadable",
    operation: "search",
  },
  {
    failure: RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED),
    reason: "lookup_failed",
    operation: "fetch",
  },
  {
    failure: RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_SCOPE_MISSING),
    reason: "invalid_scope",
    operation: "search",
  },
  {
    failure: RegisteredError.of(COMMON_ERRORS.INTERNAL_ERROR),
    reason: "lookup_failed",
    operation: "fetch",
  },
] as const;

describe("resolveMentionCredentials — what a failed lookup does", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mentionCredentialsFailed.reset();
  });

  it.each(FAILURES_THAT_MARK_NOTHING.map((row) => ({ ...row, code: row.failure.code })))(
    "rejects with the registered error, marks nothing, counts it as $reason and logs it with the queue's job id when the lookup fails with $code",
    async ({ failure, reason, operation }) => {
      const arranged = arrangeLookup(err(failure));

      await expect(
        resolveMentionCredentials(
          {
            channelId: CHANNEL_ID,
            accountId: ACCOUNT_ID,
            providerName: PROVIDER_NAME,
            operation,
            jobId: JOB_ID,
          },
          arranged.deps
        )
      ).rejects.toBe(failure);

      expect(arranged.repositoryCalls).toStrictEqual([
        { ids: [CHANNEL_ID], accountId: ACCOUNT_ID },
      ]);
      expect(arranged.record).not.toHaveBeenCalled();
      expect(await readCredentialsFailed()).toStrictEqual([{ labels: { reason }, value: 1 }]);
      expect(workerLogger.error.mock.calls).toEqual([
        [
          {
            err: failure,
            channelId: CHANNEL_ID,
            provider: PROVIDER_NAME,
            operation,
            jobId: JOB_ID,
          },
          "Mention job credential lookup failed",
        ],
      ]);
    }
  );

  it.each([
    { operation: "search", context: "Credential lookup failed during mention search" },
    { operation: "fetch", context: "Credential lookup failed during mention fetch" },
  ] as const)(
    "records the auth failure once with the job's tenant and rejects with the recorder helper's error when a $operation job finds no credentials",
    async ({ operation, context }) => {
      const arranged = arrangeLookup(ok([]));

      await expect(
        resolveMentionCredentials(
          {
            channelId: CHANNEL_ID,
            accountId: ACCOUNT_ID,
            providerName: PROVIDER_NAME,
            operation,
            jobId: JOB_ID,
          },
          arranged.deps
        )
      ).rejects.toStrictEqual(
        new Error(`AUTH error for channel ${CHANNEL_ID} (${PROVIDER_NAME}): ${context}`)
      );

      expect(arranged.repositoryCalls).toStrictEqual([
        { ids: [CHANNEL_ID], accountId: ACCOUNT_ID },
      ]);
      expect(arranged.record.mock.calls).toStrictEqual([
        [CHANNEL_ID, PROVIDER_NAME, context, ACCOUNT_ID],
      ]);
      expect(await readCredentialsFailed()).toStrictEqual([]);
      expect(workerLogger.error).not.toHaveBeenCalled();
    }
  );

  it("still rejects with CREDENTIALS_NOT_FOUND, handing out no credentials, when the recorder's helper resolves", async () => {
    vi.mocked(handleProviderAuthError).mockResolvedValueOnce(undefined as never);
    const arranged = arrangeLookup(ok([]));

    await expect(
      resolveMentionCredentials(
        {
          channelId: CHANNEL_ID,
          accountId: ACCOUNT_ID,
          providerName: PROVIDER_NAME,
          operation: "search",
          jobId: JOB_ID,
        },
        arranged.deps
      )
    ).rejects.toStrictEqual(RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_NOT_FOUND));

    expect(vi.mocked(handleProviderAuthError).mock.calls).toStrictEqual([
      [
        arranged.deps.authFailureRecorder,
        CHANNEL_ID,
        PROVIDER_NAME,
        "Credential lookup failed during mention search",
        ACCOUNT_ID,
      ],
    ]);
    expect(await readCredentialsFailed()).toStrictEqual([]);
    expect(workerLogger.error).not.toHaveBeenCalled();
  });
});

describe("startMentionIngestWorker — a malformed key", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refuses to start, naming the variable and never its value, before it opens a connection or a queue worker", async () => {
    await expect(
      startMentionIngestWorker({ prisma: {} as PrismaClient, registerShutdown: false })
    ).rejects.toStrictEqual(
      new Error("PLATFORM_ENCRYPTION_KEY must be 32 bytes (256-bit) encoded as base64")
    );

    expect(vi.mocked(Redis)).not.toHaveBeenCalled();
    expect(vi.mocked(Worker)).not.toHaveBeenCalled();
  });
});
