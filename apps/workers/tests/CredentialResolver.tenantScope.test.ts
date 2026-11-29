/**
 * @file CredentialResolver.tenantScope.test.ts
 * @description Unit tests for the tenant-scoped credential resolver.
 *   `resolve(channelId, accountId)` MUST forward the caller's `accountId` to the
 *   guarded repository so the lookup is scoped to the caller's tenant. An
 *   own-scope caller decrypts and receives the plaintext credentials; a
 *   foreign-scope caller receives `CREDENTIALS_NOT_FOUND` with NOTHING decrypted
 *   (the scoped query returns zero rows, so no plaintext is ever produced). A
 *   failed lookup is never read as "not found": the repository's own failure is
 *   passed on unchanged, and a repository that raises yields
 *   `CREDENTIALS_LOOKUP_FAILED` with the raised error as its cause, or, for a
 *   raised value that is not an `Error`, a cause that names the value's type and
 *   never its content. No DB; a plain fake repository stands in for the guarded
 *   adapter.
 * @layer infrastructure
 */

import { describe, it, expect } from "vitest";
import assert from "node:assert/strict";
import { CREDENTIALS_ERRORS, RegisteredError, err, ok, type Result } from "@shared/types";
import { CredentialResolver } from "../src/services/CredentialResolver.js";

const CHANNEL_ID = "ch-owned-by-a";
const OWNER_ACCOUNT_ID = "acct-a";
const FOREIGN_ACCOUNT_ID = "acct-b";
const DECRYPTED_CREDENTIALS = { accessToken: "plaintext-secret-A" } as const;

interface SeededChannel {
  id: string;
  ownerAccountId: string;
  credentials: unknown;
}

interface RepoCall {
  ids: string[];
  accountId: string | undefined;
}

/**
 * Fake tenant-scoped channel-credentials repository. Models the guarded
 * `getChannelsByIds(ids, accountId)` contract: a row is only returned —
 * and therefore only "decrypted" — when the caller's `accountId` matches the
 * row's owner. Records every call so tests can assert the resolver forwards the
 * tenant scope. A fresh instance is built per test, so there is no shared state
 * to reset between cases.
 */
function createFakeScopedRepo(seed: SeededChannel[]) {
  const calls: RepoCall[] = [];
  let decryptExposures = 0;
  return {
    calls,
    get decryptExposures(): number {
      return decryptExposures;
    },
    async getChannelsByIds(
      ids: string[],
      accountId?: string
    ): Promise<Result<Array<{ id: string; credentials: unknown }>, RegisteredError>> {
      calls.push({ ids, accountId });
      const scopedRows = seed.filter(
        (channel) => ids.includes(channel.id) && channel.ownerAccountId === accountId
      );
      // Decryption only happens for rows the tenant-scoped query actually returns.
      const mapped = scopedRows.map((channel) => {
        decryptExposures += 1;
        return { id: channel.id, credentials: channel.credentials };
      });
      return ok(mapped);
    },
  };
}

/** A repository whose lookup answers `failure` and reads no row. */
function createFailingRepo(failure: RegisteredError) {
  return {
    async getChannelsByIds(): Promise<Result<never, RegisteredError>> {
      return err(failure);
    },
  };
}

/** A repository whose lookup raises `raised` instead of answering. */
function createRaisingRepo(raised: unknown) {
  return {
    async getChannelsByIds(): Promise<Result<never, RegisteredError>> {
      throw raised;
    },
  };
}

describe("CredentialResolver — tenant-scoped resolve", () => {
  describe("own-scope caller", () => {
    it("forwards the caller accountId to the repository and returns the decrypted credentials", async () => {
      const repo = createFakeScopedRepo([
        { id: CHANNEL_ID, ownerAccountId: OWNER_ACCOUNT_ID, credentials: DECRYPTED_CREDENTIALS },
      ]);
      const resolver = new CredentialResolver(repo);

      const result = await resolver.resolve(CHANNEL_ID, OWNER_ACCOUNT_ID);

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value).toEqual(DECRYPTED_CREDENTIALS);
      }
      // Security contract: the lookup MUST be scoped to the caller's accountId.
      expect(repo.calls).toEqual([{ ids: [CHANNEL_ID], accountId: OWNER_ACCOUNT_ID }]);
      expect(repo.decryptExposures).toBe(1);
    });
  });

  describe("foreign-scope caller", () => {
    it("returns CREDENTIALS_NOT_FOUND and decrypts NOTHING for a channel owned by another tenant", async () => {
      const repo = createFakeScopedRepo([
        { id: CHANNEL_ID, ownerAccountId: OWNER_ACCOUNT_ID, credentials: DECRYPTED_CREDENTIALS },
      ]);
      const resolver = new CredentialResolver(repo);

      const result = await resolver.resolve(CHANNEL_ID, FOREIGN_ACCOUNT_ID);

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect({
          code: result.error.code,
          params: result.error.params,
          cause: result.error.cause,
        }).toEqual({ code: "CREDENTIALS_NOT_FOUND", params: undefined, cause: undefined });
      }
      // The lookup is scoped to the FOREIGN caller (not the owner), so the
      // guarded query returns zero rows and no plaintext is ever produced.
      expect(repo.calls).toEqual([{ ids: [CHANNEL_ID], accountId: FOREIGN_ACCOUNT_ID }]);
      expect(repo.decryptExposures).toBe(0);
    });
  });

  describe("a failed lookup", () => {
    it("passes the repository's own failure on unchanged, whatever its code", async () => {
      const failures = [
        RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE, { keyVersion: 7 }),
        RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED),
        RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_SCOPE_MISSING),
      ];

      const results = await Promise.all(
        failures.map((failure) =>
          new CredentialResolver(createFailingRepo(failure)).resolve(CHANNEL_ID, OWNER_ACCOUNT_ID)
        )
      );

      expect(results).toHaveLength(failures.length);
      results.forEach((result, index) => {
        expect(result.ok ? result.value : result.error).toBe(failures[index]);
      });
    });

    it("returns CREDENTIALS_LOOKUP_FAILED with the raised error as its cause when the repository raises", async () => {
      const raised = new Error("Connection terminated unexpectedly");
      const resolver = new CredentialResolver(createRaisingRepo(raised));

      const result = await resolver.resolve(CHANNEL_ID, OWNER_ACCOUNT_ID);

      assert.ok(!result.ok, "a repository that raises fails the resolution");
      expect({ code: result.error.code, params: result.error.params }).toEqual({
        code: "CREDENTIALS_LOOKUP_FAILED",
        params: undefined,
      });
      expect(result.error.cause).toBe(raised);
    });

    it("returns CREDENTIALS_LOOKUP_FAILED whose cause names the type of a raised value that is not an Error, never its content", async () => {
      const raised = "credentialsCiphertext=c2VjcmV0";
      const resolver = new CredentialResolver(createRaisingRepo(raised));

      const result = await resolver.resolve(CHANNEL_ID, OWNER_ACCOUNT_ID);

      assert.ok(!result.ok, "a repository that raises fails the resolution");
      expect({ code: result.error.code, params: result.error.params }).toEqual({
        code: "CREDENTIALS_LOOKUP_FAILED",
        params: undefined,
      });
      expect(result.error.cause).toStrictEqual(
        new Error("The channel repository raised a value of type string, not an Error")
      );
    });
  });
});
