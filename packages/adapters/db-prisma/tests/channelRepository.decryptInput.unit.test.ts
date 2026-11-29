/**
 * @file channelRepository.decryptInput.unit.test.ts
 * @description Pins the channel repository's side of the `Channel.credentials` contract:
 *              the injected decryptor receives each row's own id with its four envelope
 *              columns (the writer binds that id as AAD); a row that does not decrypt fails
 *              the lookup with `CREDENTIALS_UNREADABLE` and the row's key version, after
 *              exactly one log entry naming the code, the channel and the key version, never
 *              the envelope; and a query that raises fails it with `CREDENTIALS_LOOKUP_FAILED`
 *              before any row is decrypted. Tier 0: no DB, no Redis.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import type { PrismaClient } from "@infra/prisma";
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
});
