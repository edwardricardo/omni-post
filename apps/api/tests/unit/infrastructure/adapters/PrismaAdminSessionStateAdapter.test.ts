/**
 * @file PrismaAdminSessionStateAdapter.test.ts
 * @description Unit tests for PrismaAdminSessionStateAdapter: the state each shape of the stored
 *              session answers, the one read it makes, and a store that raises answering the `err`
 *              arm and never a state.
 * @layer infrastructure
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COMMON_ERRORS, ok } from "@shared/types";
import { SESSION_STATE } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { PrismaAdminSessionStateAdapter } from "../../../../src/infrastructure/adapters/PrismaAdminSessionStateAdapter.js";

const { logError } = vi.hoisted(() => ({ logError: vi.fn() }));

vi.mock("../../../../src/lib/logger.js", () => ({
  createLogger: () => ({ error: logError }),
}));

const QUERY = { sessionId: "session-1", subjectId: "admin-1", role: "ADMIN" } as const;
const MINUTE_MS = 60_000;

/** The stored session as the read selects it: open, unexpired, of an active `ADMIN`. */
function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    isActive: true,
    expiresAt: new Date(Date.now() + MINUTE_MS),
    userId: QUERY.subjectId,
    user: { isActive: true, role: { name: QUERY.role } },
    ...overrides,
  };
}

function makeAdapter(findUnique: () => Promise<unknown>) {
  const read = vi.fn(findUnique);
  const prisma = { adminSession: { findUnique: read } } as unknown as PrismaClient;
  return { adapter: new PrismaAdminSessionStateAdapter(prisma), read };
}

describe("PrismaAdminSessionStateAdapter", () => {
  beforeEach(() => {
    logError.mockReset();
  });

  it.each([
    ["an open session of an active administrator with the role", makeRow(), SESSION_STATE.LIVE],
    ["no session", null, SESSION_STATE.SESSION_CLOSED],
    ["a closed session", makeRow({ isActive: false }), SESSION_STATE.SESSION_CLOSED],
    [
      "an expired session",
      makeRow({ expiresAt: new Date(Date.now() - MINUTE_MS) }),
      SESSION_STATE.SESSION_CLOSED,
    ],
    [
      "a session of another administrator",
      makeRow({ userId: "admin-2" }),
      SESSION_STATE.SESSION_CLOSED,
    ],
    [
      "a deactivated administrator",
      makeRow({ user: { isActive: false, role: { name: QUERY.role } } }),
      SESSION_STATE.SUBJECT_INACTIVE,
    ],
    [
      "an administrator with another role",
      makeRow({ user: { isActive: true, role: { name: "SUPPORT" } } }),
      SESSION_STATE.ROLE_CHANGED,
    ],
  ])("answers the state of %s", async (_shape, row, state) => {
    const { adapter } = makeAdapter(async () => row);

    expect(await adapter.read(QUERY)).toEqual(ok(state));
  });

  it("reads one row, by the session's primary key", async () => {
    const { adapter, read } = makeAdapter(async () => makeRow());

    await adapter.read(QUERY);

    expect(read).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ where: { id: QUERY.sessionId } }));
  });

  it("returns the store's failure and no state when the read raises", async () => {
    const failure = new Error("fixture: connection refused");
    const { adapter } = makeAdapter(async () => {
      throw failure;
    });

    const answered = await adapter.read(QUERY);

    expect(answered.ok).toBe(false);
    if (answered.ok) return;
    expect(answered.error.code).toBe(COMMON_ERRORS.TRANSIENT_FAILURE.code);
    expect(answered.error.cause).toBe(failure);
    expect(logError.mock.calls.map(([fields]) => fields)).toEqual([
      { err: failure, layer: "infrastructure", operation: "readAdminSessionState" },
    ]);
  });
});
