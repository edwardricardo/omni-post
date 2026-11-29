/**
 * @file channelRepository.decryptInput.unit.test.ts
 * @description Pins the channel repository's side of the `Channel.credentials` contract:
 *              the injected decryptor receives each row's own id with its four envelope
 *              columns (the writer binds that id as AAD); a row that does not decrypt fails
 *              the lookup with `CREDENTIALS_UNREADABLE` and the row's key version, after
 *              exactly one log entry naming the code, the channel and the key version, never
 *              the envelope; a query that raises fails it with `CREDENTIALS_LOOKUP_FAILED`
 *              before any row is decrypted; a channel of another tenant is answered exactly
 *              as a channel that does not exist; and no way the kernel's cipher refuses an
 *              envelope lets out any part of it, its plaintext or its key. Tier 0: no DB, no
 *              Redis.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import type { PrismaClient } from "@infra/prisma";
import type { RegisteredError } from "@shared/types";
import {
  CHANNEL_CREDENTIALS_FIELD_NAME,
  createEncryptionKeyRing,
  decryptChannelCredentials,
  encryptChannelCredentials,
  encryptWithContext,
} from "@shared/types/channelCredentialsCrypto.js";
import {
  createChannelRepository,
  type ChannelCredentialsDecryptor,
} from "../src/ChannelRepository.js";

// The repository creates its logger at module scope, so the spy is installed through
// the factory it imports rather than injected.
const { loggerError } = vi.hoisted(() => ({ loggerError: vi.fn() }));
vi.mock("@observability/logger", () => ({
  createLogger: () => ({ error: loggerError, warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

/** A channel row as `tx.channel.findMany` returns it. */
interface ChannelRow {
  id: string;
  projectId: string;
  accountId: string;
  provider: string;
  handle: string;
  credentialsCiphertext: string;
  credentialsIv: string;
  credentialsAuthTag: string;
  credentialsKeyVersion: number;
}

/** A row whose envelope values are distinct, recognisable strings derived from its id. */
function makeChannelRow(overrides: Partial<ChannelRow> = {}): ChannelRow {
  const id = overrides.id ?? "ch-1";
  return {
    id,
    projectId: "proj-1",
    accountId: "acc-1",
    provider: "X",
    handle: `@${id}`,
    credentialsCiphertext: `ciphertext-of-${id}`,
    credentialsIv: `iv-of-${id}`,
    credentialsAuthTag: `tag-of-${id}`,
    credentialsKeyVersion: 1,
    ...overrides,
  };
}

/**
 * A client whose transaction binds the GUC, and whose `channel.findMany` returns the rows given,
 * or raises the error given.
 */
function makeClient(outcome: ChannelRow[] | Error): PrismaClient {
  const findMany =
    outcome instanceof Error
      ? vi.fn().mockRejectedValue(outcome)
      : vi.fn().mockResolvedValue(outcome);
  return {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        $executeRaw: vi.fn().mockResolvedValue(1),
        channel: { findMany },
      }),
  } as unknown as PrismaClient;
}

/** A client whose `channel.findMany` raises `raised`, whatever kind of value it is. */
function makeClientRaising(raised: unknown): PrismaClient {
  const findMany = vi.fn(async () => {
    throw raised;
  });
  return {
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({ $executeRaw: vi.fn().mockResolvedValue(1), channel: { findMany } }),
  } as unknown as PrismaClient;
}

/** The query a scoped client receives: the ids asked for and the caller's tenant. */
interface ScopedQuery {
  where: { id: { in: string[] }; accountId?: string };
}

/**
 * A client that answers `channel.findMany` as the database does, with the rows of the ids asked
 * for that the caller's tenant owns, and that counts its transactions and queries. A predicate
 * with no `accountId` matches every tenant, as Prisma drops an undefined field from a `where`.
 */
function makeScopedClient(rows: ChannelRow[]) {
  const findMany = vi.fn(async (query: ScopedQuery) =>
    rows.filter(
      (row) =>
        query.where.id.in.includes(row.id) &&
        (query.where.accountId === undefined || row.accountId === query.where.accountId)
    )
  );
  const transaction = vi.fn(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({ $executeRaw: vi.fn().mockResolvedValue(1), channel: { findMany } })
  );
  return {
    client: { $transaction: transaction } as unknown as PrismaClient,
    spies: { transaction, findMany },
  };
}

/**
 * Everything a failure lets out: the error's message, its JSON, its parameters, its properties
 * hidden ones included, the message and stack of each error along its cause chain, and the
 * logger's calls, written both as JSON and through `inspect`.
 */
function everythingTold(error: RegisteredError | undefined, logCalls: unknown): string {
  const chain: string[] = [];
  let link: unknown = error;
  while (link instanceof Error) {
    chain.push(link.message, String(link.stack));
    link = link.cause;
  }
  return [
    JSON.stringify(error),
    JSON.stringify(error?.params),
    inspect(error, { showHidden: true, depth: 10 }),
    ...chain,
    JSON.stringify(logCalls),
    inspect(logCalls, { showHidden: true, depth: 10 }),
  ].join("\n");
}

describe("ChannelRepository — decrypt input and decrypt failure", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("hands the decryptor each row's own id with its four envelope columns", async () => {
    const rows = [makeChannelRow({ id: "ch-1" }), makeChannelRow({ id: "ch-2" })];
    const decrypt = vi.fn<ChannelCredentialsDecryptor>().mockReturnValue({ accessToken: "tok" });
    const repo = createChannelRepository({ decryptCredentials: decrypt }, makeClient(rows));

    const result = await repo.getChannelsByIds(["ch-1", "ch-2"], "acc-1");

    assert.ok(result.ok, "both rows decrypt, so the lookup succeeds");
    expect(result.value.map((channel) => channel.credentials)).toEqual([
      { accessToken: "tok" },
      { accessToken: "tok" },
    ]);
    expect(decrypt.mock.calls).toEqual([
      [
        {
          channelId: "ch-1",
          envelope: {
            credentialsCiphertext: "ciphertext-of-ch-1",
            credentialsIv: "iv-of-ch-1",
            credentialsAuthTag: "tag-of-ch-1",
            credentialsKeyVersion: 1,
          },
        },
      ],
      [
        {
          channelId: "ch-2",
          envelope: {
            credentialsCiphertext: "ciphertext-of-ch-2",
            credentialsIv: "iv-of-ch-2",
            credentialsAuthTag: "tag-of-ch-2",
            credentialsKeyVersion: 1,
          },
        },
      ],
    ]);
    expect(loggerError).not.toHaveBeenCalled();
  });

  it("returns CREDENTIALS_UNREADABLE with the row's key version and logs once by code, channel id and key version when a row does not decrypt", async () => {
    const row = makeChannelRow({ id: "ch-7", credentialsKeyVersion: 7 });
    const decrypt = vi.fn<ChannelCredentialsDecryptor>().mockImplementation(() => {
      throw new Error("Decryption failed: keyVersion 7 is not configured");
    });
    const repo = createChannelRepository({ decryptCredentials: decrypt }, makeClient([row]));

    const result = await repo.getChannelsByIds(["ch-7"], "acc-1");

    assert.ok(!result.ok, "a row that does not decrypt fails the whole lookup");
    expect({
      code: result.error.code,
      params: result.error.params,
      cause: result.error.cause,
    }).toEqual({ code: "CREDENTIALS_UNREADABLE", params: { keyVersion: 7 }, cause: undefined });
    expect(JSON.parse(JSON.stringify(result.error))).toEqual({
      name: "RegisteredError",
      code: "CREDENTIALS_UNREADABLE",
    });
    expect(loggerError).toHaveBeenCalledTimes(1);
    const [fields] = loggerError.mock.calls[0] ?? [];
    expect(fields).toEqual({
      code: "CREDENTIALS_UNREADABLE",
      channelId: "ch-7",
      keyVersion: 7,
      reason: "Decryption failed: keyVersion 7 is not configured",
    });
    const told = [
      JSON.stringify(loggerError.mock.calls),
      result.error.message,
      JSON.stringify(result.error.params),
      JSON.stringify(result.error),
    ].join("\n");
    for (const envelopeValue of [
      row.credentialsCiphertext,
      row.credentialsIv,
      row.credentialsAuthTag,
    ]) {
      expect(told).not.toContain(envelopeValue);
    }
  });

  it("returns CREDENTIALS_LOOKUP_FAILED with the database's error as its cause and decrypts nothing when the query raises", async () => {
    const raised = new Error("Connection terminated unexpectedly");
    const decrypt = vi.fn<ChannelCredentialsDecryptor>();
    const repo = createChannelRepository({ decryptCredentials: decrypt }, makeClient(raised));

    const result = await repo.getChannelsByIds(["ch-1"], "acc-1");

    assert.ok(!result.ok, "a query that raises fails the lookup");
    expect({ code: result.error.code, params: result.error.params }).toEqual({
      code: "CREDENTIALS_LOOKUP_FAILED",
      params: undefined,
    });
    expect(result.error.cause).toBe(raised);
    expect(decrypt).not.toHaveBeenCalled();
    expect(loggerError.mock.calls).toEqual([
      [{ err: raised, code: "CREDENTIALS_LOOKUP_FAILED" }, "getChannelsByIds error"],
    ]);
  });

  it("names only the type of a raised value that is not an Error, in the failure's cause and in the log line, never its content", async () => {
    const sentinel = "sentinel-ciphertext-c2VjcmV0";
    const decrypt = vi.fn<ChannelCredentialsDecryptor>();
    const repo = createChannelRepository(
      { decryptCredentials: decrypt },
      makeClientRaising(`credentialsCiphertext=${sentinel}`)
    );

    const result = await repo.getChannelsByIds(["ch-1"], "acc-1");

    assert.ok(!result.ok, "a query that raises fails the lookup");
    expect(everythingTold(result.error, loggerError.mock.calls)).not.toContain(sentinel);
    const typeOnly = new Error("The store raised a value that is not an Error, of type string");
    expect({
      code: result.error.code,
      params: result.error.params,
      cause: result.error.cause,
    }).toStrictEqual({ code: "CREDENTIALS_LOOKUP_FAILED", params: undefined, cause: typeOnly });
    expect(loggerError.mock.calls).toEqual([
      [{ err: typeOnly, code: "CREDENTIALS_LOOKUP_FAILED" }, "getChannelsByIds error"],
    ]);
    expect(decrypt).not.toHaveBeenCalled();
  });

  it("answers a channel of another tenant exactly as a channel that does not exist, decrypting and logging nothing", async () => {
    const observe = async (ids: string[]) => {
      const scoped = makeScopedClient([makeChannelRow({ id: "ch-7", accountId: "acc-1" })]);
      const decrypt = vi.fn<ChannelCredentialsDecryptor>();
      loggerError.mockClear();
      const result = await createChannelRepository(
        { decryptCredentials: decrypt },
        scoped.client
      ).getChannelsByIds(ids, "acc-2");
      return {
        result,
        transactions: scoped.spies.transaction.mock.calls.length,
        queries: scoped.spies.findMany.mock.calls.length,
        decryptions: decrypt.mock.calls.length,
        logLines: loggerError.mock.calls.length,
      };
    };

    const foreign = await observe(["ch-7"]);
    const absent = await observe(["ch-absent"]);

    expect(foreign).toEqual({
      result: { ok: true, value: [] },
      transactions: 1,
      queries: 1,
      decryptions: 0,
      logLines: 0,
    });
    expect(absent).toEqual(foreign);
  });

  it("lets out no part of the envelope, its plaintext or its key, whichever way the kernel's cipher refuses it", async () => {
    const keyBase64 = randomBytes(32).toString("base64");
    const plaintextSecret = `plaintext-secret-${randomBytes(8).toString("hex")}`;
    const ring = createEncryptionKeyRing({
      activeKeyBase64: keyBase64,
      activeVersion: 1,
      priorKeys: new Map(),
    });
    const decrypt: ChannelCredentialsDecryptor = ({ channelId, envelope }) =>
      decryptChannelCredentials(envelope, { channelId }, ring);
    const written = encryptChannelCredentials(
      { accessToken: plaintextSecret },
      { channelId: "ch-7" },
      ring
    );
    const notJson = encryptWithContext(
      `not-json ${plaintextSecret}`,
      { fieldName: CHANNEL_CREDENTIALS_FIELD_NAME, recordId: "ch-7" },
      ring
    );
    const broken: ReadonlyArray<readonly [string, ChannelRow]> = [
      [
        "a key version the ring does not hold",
        makeChannelRow({ id: "ch-7", ...written, credentialsKeyVersion: 7 }),
      ],
      [
        "a tampered ciphertext",
        makeChannelRow({
          id: "ch-7",
          ...written,
          credentialsCiphertext: `AAAA${written.credentialsCiphertext}`,
        }),
      ],
      [
        "another row's id",
        makeChannelRow({
          id: "ch-7",
          ...encryptChannelCredentials(
            { accessToken: plaintextSecret },
            { channelId: "ch-other" },
            ring
          ),
        }),
      ],
      ["a malformed tag", makeChannelRow({ id: "ch-7", ...written, credentialsAuthTag: "QUJD" })],
      [
        "a plaintext that is not JSON",
        makeChannelRow({
          id: "ch-7",
          credentialsCiphertext: notJson.encryptedValue,
          credentialsIv: notJson.iv,
          credentialsAuthTag: notJson.authTag,
          credentialsKeyVersion: notJson.keyVersion,
        }),
      ],
    ];

    const outcomes: Array<{ label: string; code: string; leaked: string[] }> = [];
    for (const [label, row] of broken) {
      loggerError.mockClear();
      const result = await createChannelRepository(
        { decryptCredentials: decrypt },
        makeClient([row])
      ).getChannelsByIds(["ch-7"], "acc-1");
      const told = everythingTold(result.ok ? undefined : result.error, loggerError.mock.calls);
      const secrets = [
        row.credentialsCiphertext,
        row.credentialsIv,
        row.credentialsAuthTag,
        written.credentialsCiphertext,
        written.credentialsIv,
        written.credentialsAuthTag,
        plaintextSecret,
        keyBase64,
      ];
      outcomes.push({
        label,
        code: result.ok ? "ok" : result.error.code,
        leaked: secrets.filter((secret) => told.includes(secret)),
      });
    }

    expect(outcomes).toEqual(
      broken.map(([label]) => ({ label, code: "CREDENTIALS_UNREADABLE", leaked: [] }))
    );
  });
});
