/**
 * @file publishWorkerTenantIsolation.integration.test.ts
 * @description MERGE-BLOCKING two-tenant publish regression for the worker
 *   tenant scoping, exercised against a REAL database with the REAL worker
 *   collaborators (`CredentialResolver`, `ChannelAuthFailureRecorder`,
 *   `PublishHandler`) wired over the production `createPrismaRepoAdapter`.
 *   The channel envelopes are written by the API's own `ChannelCredentialsCrypto`
 *   and read through the workers' own decryptor, so the own-tenant cases also
 *   prove the contract between the two processes: what the API writes, with the
 *   channel id bound as AAD, the workers read.
 *
 *   Workers run the raw Prisma client, with no tenant guard in their process:
 *   what isolates a job is the explicit `accountId` predicate of each query and
 *   the tenant policies of PostgreSQL. The worker's collaborators therefore run
 *   here as `omnipost_app`, the role production connects as, which the policies
 *   bind: a read that forgets to name its tenant finds nothing and turns this
 *   suite red. The owner channel only seeds, reads the outcome and cleans up.
 *   This suite proves it end to end:
 *
 *     - own-tenant job: credentials resolve, the provider receives the tenant's
 *       plaintext token, and the publish log lands OK;
 *     - foreign `(channelId, accountId)` pair: the job fails with AUTH, the
 *       provider is never invoked, NOTHING is decrypted (the decrypt callback
 *       is never entered), no plaintext reaches the error log, and the victim
 *       channel's reauth state is untouched;
 *     - a post of another tenant than the job's: nothing is published, no
 *       credential is read, and no thread is created over it, while a thread of
 *       the owning tenant is published and stored;
 *     - a soft-deleted post: the job ends with no retry and publishes nothing;
 *     - payload that names no tenant: the job is refused with
 *       `CREDENTIALS_LOOKUP_SCOPE_MISSING`, its one publish log row is the ERR
 *       row with that code, the provider is never invoked, nothing is decrypted
 *       and no channel of either tenant changes;
 *     - reauth recorder: a foreign tenant flips no flag and emits no outbox
 *       event, while the owner flips both;
 *     - key versions: a row written under version 1 decrypts once the workers
 *       rotate to version 2 and keep the old key as `PLATFORM_ENCRYPTION_KEY_V1`,
 *       and a row stamped with a version the workers' ring does not hold fails
 *       its lookup and its resolution with `CREDENTIALS_UNREADABLE`, carrying
 *       that version, and its job with that code and version in the publish
 *       log before the provider is invoked;
 *     - the same unreadable row met by the mention jobs' credential step, over
 *       the real resolver and the real recorder, leaves the reauth flag down and
 *       writes no outbox event.
 *
 *   The two writers name their prior keys, none, and every reader is built from
 *   explicit key fields, so no key ring reads a prior-key variable of the test
 *   environment.
 *
 *   It lives under `apps/api/tests/integration/` (node:test, real DB) rather
 *   than `apps/workers/tests/` because the worker vitest suite runs in CI
 *   without database services, and it drives worker code through the same
 *   relative-import seam `publish.flow.integration.test.ts` already uses.
 *
 * @layer infrastructure
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { type PrismaClient } from "@infra/prisma";
import { SYSTEM_TENANT_SCOPE } from "@infra/prisma/extensions/tenantGuc.js";
import { CREDENTIALS_ERRORS, RegisteredError, ok, type Result } from "@shared/types";
import { createSeedPrismaClient } from "./helpers/seedPrismaClient.js";
import { assertAppRoleSession, createAppRoleClient } from "./helpers/appRoleClient.js";
import { createChannelRepository, createPrismaRepoAdapter } from "@adapters/db-prisma";
import { EncryptionService } from "../../src/security/EncryptionService.js";
import { ChannelCredentialsCrypto } from "../../src/security/ChannelCredentialsCrypto.js";
import {
  buildWorkerEncryptionKeyRing,
  createChannelCredentialsDecryptor,
} from "../../../../apps/workers/src/services/channelCredentialsDecryptor.js";
import { CredentialResolver } from "../../../../apps/workers/src/services/CredentialResolver.js";
import { ChannelAuthFailureRecorder } from "../../../../apps/workers/src/services/ChannelAuthFailureRecorder.js";
import { PublishHandler } from "../../../../apps/workers/src/publishHandler.js";
import { resolveMentionCredentials } from "../../../../apps/workers/src/mentionIngestWorker.js";
import type {
  PublishJobInput,
  PublishProvider,
} from "../../../../apps/workers/src/publishHandlerTypes.js";
import {
  createMockProvider,
  createMockInstrumentation,
  createMockDatabaseInstrumentation,
  createTestWorkerMetrics,
  createSilentLogger,
  createTestThreadPlan,
} from "../../../../apps/workers/tests/setup.js";

const TAG = `pub-iso-${Date.now()}`;

// Test-local key, given to the API's writer and to the workers' decryptor
// alike, so the assertions never depend on the deployment key material.
const TEST_KEY = randomBytes(32).toString("base64");

// The API's own writer, built as `PrismaChannelRepository` builds it: the
// seeded envelopes are the ones production stores, AAD and key version included.
// Its prior keys are named, none: left out, they would be read from the test
// environment, and a prior key there filed under version 1 with other bytes
// than this key makes the strict ring refuse to build.
const apiCredentialsCrypto = new ChannelCredentialsCrypto(
  new EncryptionService({ activeKeyBase64: TEST_KEY, activeKeyVersion: 1, priorKeys: new Map() })
);

/** The registry's sentence for a row stamped with key version 7, the one the workers do not hold. */
const UNREADABLE_AT_VERSION_7 = RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE, {
  keyVersion: 7,
}).message;

interface Seeded {
  accountId: string;
  projectId: string;
  channelId: string;
  token: string;
}

/** What a failed result carries, by its code and its parameters; `ok` when it did not fail. */
function failureOf(result: Result<unknown, RegisteredError>): "ok" | Record<string, unknown> {
  return result.ok ? "ok" : { code: result.error.code, params: result.error.params };
}

describe("Publish worker — two-tenant isolation (MERGE-BLOCKING)", { concurrency: 1 }, () => {
  /** The owner channel: it seeds, reads the outcome and cleans up. */
  let base: PrismaClient;
  /** The role production connects as: everything the worker reads or writes goes through it. */
  let app: PrismaClient;
  let repo: ReturnType<typeof createPrismaRepoAdapter>;
  let resolver: CredentialResolver;
  let recorder: ChannelAuthFailureRecorder;

  let tenantA: Seeded;
  let tenantB: Seeded;
  let postId: string;
  /** Tenant B's own post, so a job of B can name a post of its tenant and a channel that is not. */
  let postIdOfB: string;
  /** Tenant A's second channel, written after the API rotated to key version 7. */
  let unknownVersionChannelId: string;

  /** Counts entries into the decrypt callback — the "nothing decrypted" probe. */
  let decryptions = 0;
  /** Credentials every provider invocation received, in order. */
  let providerCredentials: unknown[] = [];

  function buildProvider(): PublishProvider {
    const mock = createMockProvider();
    return {
      ...mock,
      publish: async (input, credentials) => {
        providerCredentials.push(credentials);
        return mock.publish(input, credentials);
      },
    };
  }

  /** The same provider, whose render answers a thread of two tweets. */
  function buildThreadProvider(): PublishProvider {
    return {
      ...buildProvider(),
      render: () => ok({ type: "thread" as const, content: createTestThreadPlan() }),
    };
  }

  function buildHandler(provider: PublishProvider = buildProvider()): PublishHandler {
    return new PublishHandler({
      repo,
      providerRegistry: { x: provider },
      credentialResolver: resolver,
      workerMetrics: createTestWorkerMetrics(),
      logger: createSilentLogger(),
      instrumentation: createMockInstrumentation(),
      databaseInstrumentation: createMockDatabaseInstrumentation(),
    });
  }

  async function seedChannel(
    owner: Pick<Seeded, "accountId" | "projectId">,
    name: string,
    token: string,
    writer: ChannelCredentialsCrypto
  ): Promise<string> {
    // Minted before the insert: the writer binds the channel id as AAD.
    const channelId = randomUUID();
    await base.channel.create({
      data: {
        id: channelId,
        projectId: owner.projectId,
        accountId: owner.accountId,
        provider: "X",
        handle: `${TAG}-${name}-handle`,
        ...writer.encrypt({ accessToken: token }, { recordId: channelId }),
      },
    });
    return channelId;
  }

  async function seedPost(owner: Pick<Seeded, "accountId" | "projectId">): Promise<string> {
    const post = await base.post.create({
      data: { projectId: owner.projectId, accountId: owner.accountId },
    });
    await base.postContent.create({
      data: {
        postId: post.id,
        accountId: owner.accountId,
        locale: "es",
        body: `${TAG} body`,
        tags: [],
      },
    });
    return post.id;
  }

  async function seedTenant(name: string): Promise<Seeded> {
    const account = await base.account.create({
      data: {
        name: `${TAG}-${name}`,
        email: `${TAG}-${name}-${randomUUID()}@test.local`,
        slug: `${TAG}-${name}-${randomUUID()}`,
      },
    });
    const project = await base.project.create({
      data: { accountId: account.id, name: `${TAG}-${name}-project` },
    });
    const owner = { accountId: account.id, projectId: project.id };
    const token = `tok-${name}-${randomUUID()}`;
    const channelId = await seedChannel(owner, name, token, apiCredentialsCrypto);
    return { ...owner, channelId, token };
  }

  before(async () => {
    base = createSeedPrismaClient();
    app = createAppRoleClient();
    await assertAppRoleSession(app);

    tenantA = await seedTenant("A");
    tenantB = await seedTenant("B");
    unknownVersionChannelId = await seedChannel(
      tenantA,
      "A-v7",
      `tok-A-v7-${randomUUID()}`,
      new ChannelCredentialsCrypto(
        new EncryptionService({
          activeKeyBase64: TEST_KEY,
          activeKeyVersion: 7,
          priorKeys: new Map(),
        })
      )
    );

    // The workers' own decryptor, built the way publishWorker builds it from its env.
    const decryptForWorker = createChannelCredentialsDecryptor(
      buildWorkerEncryptionKeyRing({
        PLATFORM_ENCRYPTION_KEY: TEST_KEY,
        PLATFORM_ENCRYPTION_KEY_VERSION: 1,
      })
    );
    repo = createPrismaRepoAdapter({
      prisma: app,
      decryptChannelCredentials: (input) => {
        decryptions += 1;
        return decryptForWorker(input);
      },
    });
    resolver = new CredentialResolver(repo);
    recorder = new ChannelAuthFailureRecorder({ prisma: app });

    postId = await seedPost(tenantA);
    postIdOfB = await seedPost(tenantB);
  });

  after(async () => {
    const channelIds = [tenantA.channelId, tenantB.channelId, unknownVersionChannelId];
    const projectIds = [tenantA.projectId, tenantB.projectId];
    const accountIds = [tenantA.accountId, tenantB.accountId];
    // FK order: publish logs → outbox events → posts → channels → projects → accounts.
    await base.publishLog
      .deleteMany({ where: { channelId: { in: channelIds } } })
      .catch(() => undefined);
    await base.outboxEvent
      .deleteMany({ where: { aggregateId: { in: channelIds } } })
      .catch(() => undefined);
    await base.post.deleteMany({ where: { projectId: { in: projectIds } } }).catch(() => undefined);
    await base.channel.deleteMany({ where: { id: { in: channelIds } } }).catch(() => undefined);
    await base.project.deleteMany({ where: { id: { in: projectIds } } }).catch(() => undefined);
    await base.account.deleteMany({ where: { id: { in: accountIds } } }).catch(() => undefined);
    await app.$disconnect();
    await base.$disconnect();
  });

  describe("credential resolution is confined to the caller's tenant", () => {
    it("resolves each tenant's own channel to its own plaintext credentials", async () => {
      const ownA = await resolver.resolve(tenantA.channelId, tenantA.accountId);
      assert.ok(ownA.ok, "tenant A must resolve its own channel");
      assert.deepStrictEqual(ownA.value, { accessToken: tenantA.token });

      const ownB = await resolver.resolve(tenantB.channelId, tenantB.accountId);
      assert.ok(ownB.ok, "tenant B must resolve its own channel");
      assert.deepStrictEqual(ownB.value, { accessToken: tenantB.token });
    });

    it("returns CREDENTIALS_NOT_FOUND and decrypts nothing when the tenant does not own the channel", async () => {
      const decryptionsBefore = decryptions;

      const foreign = await resolver.resolve(tenantA.channelId, tenantB.accountId);

      assert.strictEqual(foreign.ok, false, "a foreign tenant must not resolve credentials");
      if (!foreign.ok) {
        assert.strictEqual(foreign.error.code, "CREDENTIALS_NOT_FOUND");
      }
      assert.strictEqual(
        decryptions,
        decryptionsBefore,
        "the scoped query returns no row, so no envelope may be decrypted"
      );
    });
  });

  describe("publish jobs", () => {
    it("publishes with the owning tenant's credentials and logs OK", async () => {
      providerCredentials = [];
      const dedupeKey = `${TAG}-own`;

      await buildHandler().handleJob({
        payload: { postId, channelId: tenantA.channelId, accountId: tenantA.accountId },
        dedupeKey,
      });

      assert.deepStrictEqual(
        providerCredentials,
        [{ accessToken: tenantA.token }],
        "the provider must receive exactly the owning tenant's credentials"
      );
      const okLog = await base.publishLog.findFirst({ where: { dedupeKey, status: "OK" } });
      assert.ok(okLog, "an OK publish log must be written");
      assert.strictEqual(okLog.channelId, tenantA.channelId);
    });

    it("fails a job that claims a foreign tenant without decrypting or touching the victim", async () => {
      providerCredentials = [];
      const decryptionsBefore = decryptions;
      const dedupeKey = `${TAG}-foreign`;

      await assert.rejects(
        buildHandler().handleJob({
          // The attack shape: tenant B's scope over a channel owned by tenant A.
          payload: {
            postId: postIdOfB,
            channelId: tenantA.channelId,
            accountId: tenantB.accountId,
          },
          dedupeKey,
        }),
        /AUTH/
      );

      assert.deepStrictEqual(providerCredentials, [], "the provider must never be invoked");
      assert.strictEqual(
        decryptions,
        decryptionsBefore,
        "no credential envelope may be decrypted for a foreign tenant"
      );

      const errLog = await base.publishLog.findFirst({ where: { dedupeKey, status: "ERR" } });
      assert.ok(errLog, "an ERR publish log must record the failure");
      assert.strictEqual((errLog.payload as { error?: string }).error, "AUTH");
      assert.ok(
        !JSON.stringify(errLog.payload).includes(tenantA.token),
        "no plaintext credential may reach the error log"
      );

      const victim = await base.channel.findUniqueOrThrow({ where: { id: tenantA.channelId } });
      assert.strictEqual(victim.needsReauth, false, "the victim channel keeps its reauth state");
      assert.strictEqual(victim.authFailedAt, null);
    });

    it("refuses a job whose payload names no tenant with one ERR row carrying CREDENTIALS_LOOKUP_SCOPE_MISSING, decrypting nothing and changing no channel of either tenant", async () => {
      providerCredentials = [];
      const decryptionsBefore = decryptions;
      const dedupeKey = `${TAG}-unscoped`;
      const scopeMissing = CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_SCOPE_MISSING.code;

      await assert.rejects(
        buildHandler().handleJob({
          // A queue's data is not typed at run time: this is the job a malformed payload makes.
          payload: {
            postId,
            channelId: tenantA.channelId,
          } as unknown as PublishJobInput["payload"],
          dedupeKey,
        }),
        { name: "RegisteredError", code: scopeMissing }
      );

      assert.deepStrictEqual(providerCredentials, [], "the provider must never be invoked");
      assert.strictEqual(
        decryptions,
        decryptionsBefore,
        "no credential envelope may be read for a job that names no tenant"
      );

      const rows = await base.publishLog.findMany({ where: { dedupeKey } });
      assert.deepStrictEqual(
        rows.map((row) => ({
          status: row.status,
          channelId: row.channelId,
          error: (row.payload as { error?: string }).error,
        })),
        [{ status: "ERR", channelId: tenantA.channelId, error: scopeMissing }],
        "the refusal writes its ERR row and no RUNNING row"
      );

      const channels = await base.channel.findMany({
        where: { id: { in: [tenantA.channelId, tenantB.channelId] } },
        select: { needsReauth: true, authFailedAt: true },
      });
      assert.deepStrictEqual(
        channels,
        [
          { needsReauth: false, authFailedAt: null },
          { needsReauth: false, authFailedAt: null },
        ],
        "no channel of either tenant changes"
      );
    });
  });

  describe("the post of a job is read under the job's tenant", () => {
    it("publishes nothing when the post belongs to another tenant than the job", async () => {
      providerCredentials = [];
      const decryptionsBefore = decryptions;
      const dedupeKey = `${TAG}-foreign-post`;

      await assert.rejects(
        buildHandler().handleJob({
          // Tenant B's scope and channel over a post owned by tenant A.
          payload: { postId, channelId: tenantB.channelId, accountId: tenantB.accountId },
          dedupeKey,
        }),
        /NOT_FOUND/
      );

      assert.deepStrictEqual(providerCredentials, [], "the provider must never be invoked");
      assert.strictEqual(decryptions, decryptionsBefore, "no credential may be read");
      assert.deepStrictEqual(await base.publishLog.findMany({ where: { dedupeKey } }), []);
    });

    it("publishes a thread of the owning tenant and stores its tweets as published", async () => {
      const dedupeKey = `${TAG}-thread`;

      await buildHandler(buildThreadProvider()).handleJob({
        payload: { postId, channelId: tenantA.channelId, accountId: tenantA.accountId },
        dedupeKey,
      });

      const thread = await base.thread.findUniqueOrThrow({
        where: { postId },
        select: { tweets: { orderBy: { sequenceNumber: "asc" }, select: { status: true } } },
      });
      assert.deepStrictEqual(thread.tweets, [{ status: "PUBLISHED" }, { status: "PUBLISHED" }]);
      const okLog = await base.publishLog.findFirst({ where: { dedupeKey, status: "OK" } });
      assert.ok(okLog, "an OK publish log must be written");
    });

    it("answers POST_NOT_FOUND and creates no thread when the post belongs to another tenant", async () => {
      const result = await repo.createThread(
        { postId: postIdOfB, strategy: "AUTO" },
        tenantA.accountId
      );

      assert.deepStrictEqual(result, { ok: false, error: "POST_NOT_FOUND" });
      assert.strictEqual(await base.thread.count({ where: { postId: postIdOfB } }), 0);
    });

    it("reads no post for a job that names the system scope as its tenant", async () => {
      providerCredentials = [];
      const dedupeKey = `${TAG}-system-scope`;

      await assert.rejects(
        buildHandler().handleJob({
          payload: { postId, channelId: tenantA.channelId, accountId: SYSTEM_TENANT_SCOPE },
          dedupeKey,
        }),
        /NOT_FOUND/
      );

      assert.deepStrictEqual(providerCredentials, [], "the provider must never be invoked");
      assert.deepStrictEqual(await base.publishLog.findMany({ where: { dedupeKey } }), []);
    });

    it("creates no thread when the tenant it is given is the system scope", async () => {
      const result = await repo.createThread(
        { postId: postIdOfB, strategy: "AUTO" },
        SYSTEM_TENANT_SCOPE
      );

      assert.deepStrictEqual(result, { ok: false, error: "POST_NOT_FOUND" });
      assert.strictEqual(await base.thread.count({ where: { postId: postIdOfB } }), 0);
    });

    it("ends a job without a retry and without publishing when its post is soft-deleted", async () => {
      providerCredentials = [];
      const deletedPostId = await seedPost(tenantA);
      await base.post.update({ where: { id: deletedPostId }, data: { deletedAt: new Date() } });
      const dedupeKey = `${TAG}-deleted`;

      await buildHandler().handleJob({
        payload: {
          postId: deletedPostId,
          channelId: tenantA.channelId,
          accountId: tenantA.accountId,
        },
        dedupeKey,
      });

      assert.deepStrictEqual(providerCredentials, [], "the provider must never be invoked");
      assert.deepStrictEqual(await base.publishLog.findMany({ where: { dedupeKey } }), []);
    });
  });

  describe("key versions", () => {
    it("decrypts a version-1 row once the workers rotate to version 2 and keep the old key", async () => {
      const rotated = createChannelRepository(
        {
          decryptCredentials: createChannelCredentialsDecryptor(
            buildWorkerEncryptionKeyRing({
              PLATFORM_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
              PLATFORM_ENCRYPTION_KEY_VERSION: 2,
              PLATFORM_ENCRYPTION_KEY_V1: TEST_KEY,
            })
          ),
        },
        base
      );

      const resolved = await new CredentialResolver(rotated).resolve(
        tenantA.channelId,
        tenantA.accountId
      );

      assert.ok(resolved.ok, "a version-1 row must decrypt with the key kept as _V1");
      assert.deepStrictEqual(resolved.value, { accessToken: tenantA.token });
    });

    it("fails a job whose row carries a key version the ring does not hold, before the provider", async () => {
      providerCredentials = [];
      const dedupeKey = `${TAG}-unknown-version`;

      const lookup = await repo.getChannelsByIds([unknownVersionChannelId], tenantA.accountId);
      const resolved = await resolver.resolve(unknownVersionChannelId, tenantA.accountId);
      await assert.rejects(
        buildHandler().handleJob({
          payload: { postId, channelId: unknownVersionChannelId, accountId: tenantA.accountId },
          dedupeKey,
        }),
        { code: "CREDENTIALS_UNREADABLE", message: UNREADABLE_AT_VERSION_7 }
      );

      assert.deepStrictEqual(failureOf(lookup), {
        code: "CREDENTIALS_UNREADABLE",
        params: { keyVersion: 7 },
      });
      assert.deepStrictEqual(failureOf(resolved), {
        code: "CREDENTIALS_UNREADABLE",
        params: { keyVersion: 7 },
      });
      assert.deepStrictEqual(providerCredentials, [], "the provider must never be invoked");
      const errLog = await base.publishLog.findFirst({ where: { dedupeKey, status: "ERR" } });
      assert.ok(errLog, "an ERR publish log must record the failure");
      const { correlationId, ...logged } = errLog.payload as Record<string, unknown>;
      assert.deepStrictEqual(
        logged,
        { error: "CREDENTIALS_UNREADABLE", keyVersion: 7 },
        "the row names the code and the key version, and nothing of the envelope"
      );
      assert.strictEqual(typeof correlationId, "string");
    });
  });

  describe("auth-failure recorder", () => {
    it("is a no-op when the caller's tenant does not own the channel", async () => {
      await recorder.record(tenantA.channelId, "X", "revoked by provider", tenantB.accountId);

      const row = await base.channel.findUniqueOrThrow({ where: { id: tenantA.channelId } });
      assert.strictEqual(row.needsReauth, false, "a foreign tenant must not flip the reauth flag");
      assert.strictEqual(row.authFailureReason, null);
      const events = await base.outboxEvent.count({ where: { aggregateId: tenantA.channelId } });
      assert.strictEqual(events, 0, "a foreign tenant must emit no ChannelAuthFailed event");
    });

    it("flips the reauth flag and emits the event for the owning tenant", async () => {
      // A channel of its own: the foreign publish job asserts that tenant A's shared
      // channel carries no reauth flag, the foreign no-op arm asserts that and no
      // outbox event, and the shuffled order may run either of them after this arm.
      const channelId = await seedChannel(
        tenantA,
        "A-reauth",
        `tok-A-reauth-${randomUUID()}`,
        apiCredentialsCrypto
      );
      try {
        await recorder.record(channelId, "X", "revoked by provider", tenantA.accountId);

        const row = await base.channel.findUniqueOrThrow({ where: { id: channelId } });
        assert.strictEqual(row.needsReauth, true);
        assert.strictEqual(row.authFailureReason, "revoked by provider");
        assert.notStrictEqual(row.authFailedAt, null);
        const events = await base.outboxEvent.findMany({ where: { aggregateId: channelId } });
        assert.strictEqual(events.length, 1, "exactly one outbox event must be emitted");
        assert.strictEqual(events[0]?.eventType, "ChannelAuthFailed");
      } finally {
        await base.outboxEvent.deleteMany({ where: { aggregateId: channelId } });
        await base.channel.delete({ where: { id: channelId } });
      }
    });

    it("leaves the reauth flag down and writes no outbox event when a mention job meets an unreadable envelope", async () => {
      await assert.rejects(
        resolveMentionCredentials(
          {
            channelId: unknownVersionChannelId,
            accountId: tenantA.accountId,
            providerName: "x",
            operation: "search",
            jobId: `${TAG}-mention-search`,
          },
          { credentialResolver: resolver, authFailureRecorder: recorder }
        ),
        { code: "CREDENTIALS_UNREADABLE", message: UNREADABLE_AT_VERSION_7 }
      );

      const row = await base.channel.findUniqueOrThrow({ where: { id: unknownVersionChannelId } });
      assert.strictEqual(
        row.needsReauth,
        false,
        "an unreadable envelope must not ask the Member to reconnect"
      );
      assert.strictEqual(row.authFailedAt, null);
      assert.strictEqual(row.authFailureReason, null);
      const events = await base.outboxEvent.count({
        where: { aggregateId: unknownVersionChannelId },
      });
      assert.strictEqual(events, 0, "an unreadable envelope must emit no ChannelAuthFailed event");
    });
  });
});
