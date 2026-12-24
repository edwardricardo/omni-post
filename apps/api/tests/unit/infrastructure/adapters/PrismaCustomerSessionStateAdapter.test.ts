/**
 * @file PrismaCustomerSessionStateAdapter.test.ts
 * @description Unit tests for PrismaCustomerSessionStateAdapter: the state each combination of the
 *              closed-session marker and the Member's row answers, the Organization the row is read
 *              under, and the `err` arm when either store does not answer.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { InMemorySessionRevocationAdapter } from "@adapters/cache-redis";
import { COMMON_ERRORS, RegisteredError, err, ok } from "@shared/types";
import { SESSION_STATE, type SessionRevocationPort } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { PrismaCustomerSessionStateAdapter } from "../../../../src/infrastructure/adapters/PrismaCustomerSessionStateAdapter.js";

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));

vi.mock("../../../../src/lib/logger.js", () => ({
  createLogger: () => ({ error: logError }),
}));

const QUERY = {
  sessionId: "session-1",
  subjectId: "member-1",
  role: "role-1",
  accountId: "account-1",
} as const;

const LIVE_ROW = { isActive: true, roleId: QUERY.role };

function makeAdapter(
  findFirst: () => Promise<unknown>,
  revocations: SessionRevocationPort = new InMemorySessionRevocationAdapter()
) {
  const read = vi.fn(findFirst);
  const prisma = { customerUser: { findFirst: read } } as unknown as PrismaClient;
  return { adapter: new PrismaCustomerSessionStateAdapter(prisma, revocations), read };
}

describe("PrismaCustomerSessionStateAdapter", () => {
  beforeEach(() => {
    logError.mockReset();
  });

  it.each([
    ["an active Member with the role", LIVE_ROW, SESSION_STATE.LIVE],
    ["no Member, or a removed one", null, SESSION_STATE.SUBJECT_GONE],
    [
      "a deactivated Member",
      { isActive: false, roleId: QUERY.role },
      SESSION_STATE.SUBJECT_INACTIVE,
    ],
    [
      "a Member with another role",
      { isActive: true, roleId: "role-2" },
      SESSION_STATE.ROLE_CHANGED,
    ],
    ["a Member with no role", { isActive: true, roleId: null }, SESSION_STATE.ROLE_CHANGED],
  ])("answers the state of %s", async (_shape, row, state) => {
    const { adapter } = makeAdapter(async () => row);

    expect(await adapter.read(QUERY)).toEqual(ok(state));
  });

  it("answers LIVE for a Member that never held a role, whose token carries an empty one", async () => {
    const { adapter } = makeAdapter(async () => ({ isActive: true, roleId: null }));

    expect(await adapter.read({ ...QUERY, role: "" })).toEqual(ok(SESSION_STATE.LIVE));
  });

  it("answers SESSION_CLOSED for a session that carries the marker, without reading the Member", async () => {
    const revocations = new InMemorySessionRevocationAdapter();
    await revocations.revoke(QUERY.sessionId, 60);
    const { adapter, read } = makeAdapter(async () => LIVE_ROW, revocations);

    expect(await adapter.read(QUERY)).toEqual(ok(SESSION_STATE.SESSION_CLOSED));
    expect(read).not.toHaveBeenCalled();
  });

  it("reads the live row of the Member in the token's Organization alone", async () => {
    const { adapter, read } = makeAdapter(async () => LIVE_ROW);

    await adapter.read(QUERY);

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: QUERY.subjectId, accountId: QUERY.accountId, deletedAt: null },
      })
    );
  });

  it("answers SUBJECT_GONE and reads no row for a query that names no Organization", async () => {
    const { adapter, read } = makeAdapter(async () => LIVE_ROW);
    const { accountId: _accountId, ...withoutAccount } = QUERY;

    expect(await adapter.read(withoutAccount)).toEqual(ok(SESSION_STATE.SUBJECT_GONE));
    expect(read).not.toHaveBeenCalled();
  });

  it("passes on the failure of a marker store that does not answer, without reading the Member", async () => {
    const failed = err(RegisteredError.of(COMMON_ERRORS.TRANSIENT_FAILURE));
    const { adapter, read } = makeAdapter(async () => LIVE_ROW, {
      revoke: async () => failed,
      isRevoked: async () => failed,
    });

    expect(await adapter.read(QUERY)).toEqual(failed);
    expect(read).not.toHaveBeenCalled();
  });

  it("returns the database's failure and no state when the read raises", async () => {
    const failure = new Error("fixture: connection refused");
    const { adapter } = makeAdapter(async () => {
      throw failure;
    });

    const answered = await adapter.read(QUERY);

    expect(answered).toMatchObject({
      ok: false,
      error: { code: COMMON_ERRORS.TRANSIENT_FAILURE.code, cause: failure },
    });
    expect(logError.mock.calls.map(([fields]) => fields)).toEqual([
      { err: failure, layer: "infrastructure", operation: "readCustomerSessionState" },
    ]);
  });
});
