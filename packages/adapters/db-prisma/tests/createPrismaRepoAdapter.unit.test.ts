/**
 * @file createPrismaRepoAdapter.unit.test.ts
 * @description Unit tests for the DI contract of createPrismaRepoAdapter: the ping queries the
 *              injected PrismaClient, never the global singleton.
 *              Tier 0: no DB, no Redis — pure mock.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createPrismaRepoAdapter } from "../src/index.js";
import type { PrismaClient } from "@infra/prisma";

/**
 * Build a minimal PrismaClient stub with spied methods
 * for testing DI contract.
 */
function makeMockPrismaClient() {
  return {
    $queryRaw: vi.fn().mockResolvedValue([{ 1: 1 }]),
    // Model accessors (structural compatibility)
    account: {},
    project: {},
    post: {},
    channel: {},
    publishLog: {},
    analytics: {},
    thread: {},
  } as unknown as PrismaClient;
}

describe("createPrismaRepoAdapter — DI contract (PR1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("ping()", () => {
    it("asks the INJECTED client one SELECT 1 and answers ok", async () => {
      const mockClient = makeMockPrismaClient();
      const adapter = createPrismaRepoAdapter({ prisma: mockClient });

      const result = await adapter.ping();
      // A tagged template reaches the client as its array of literal parts.
      const queries = vi.mocked(mockClient.$queryRaw).mock.calls.map(([sql]) => String(sql));

      expect({ ok: result.ok, queries }).toEqual({ ok: true, queries: ["SELECT 1"] });
    });

    it("answers DATABASE_ERROR when the database does not answer", async () => {
      const mockClient = makeMockPrismaClient();
      vi.mocked(mockClient.$queryRaw).mockRejectedValueOnce(new Error("connection refused"));
      const adapter = createPrismaRepoAdapter({ prisma: mockClient });

      const result = await adapter.ping();

      expect(result).toEqual({ ok: false, error: "DATABASE_ERROR" });
    });
  });
});
