/**
 * @file session-revocation-adapter.test.ts
 * @description Tests for the two adapters of `SessionRevocationPort`: the Redis one keeps the
 *              marker's key, tag and TTL and passes the manager's failure on instead of answering
 *              that the session is not revoked, and the in-memory one keeps a marker until its TTL.
 * @layer infrastructure
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMMON_ERRORS, err, ok, type Result } from "@shared/types";
import { InMemorySessionRevocationAdapter } from "../src/in-memory-session-revocation-adapter.js";
import { RedisSessionRevocationAdapter } from "../src/redis-session-revocation-adapter.js";

const SESSION_ID = "session-1";
const SEVEN_DAYS_SECONDS = 604_800;

/** The manager's two operations, answering what the case gives them. */
function makeManager({
  set = ok(undefined),
  has = ok(false),
}: {
  set?: Result<void, "CACHE_ERROR">;
  has?: Result<boolean, "CACHE_ERROR">;
} = {}) {
  return { set: vi.fn(async () => set), has: vi.fn(async () => has) };
}

describe("RedisSessionRevocationAdapter", () => {
  it("stores the marker under the session's key, with the tag and the TTL", async () => {
    const manager = makeManager();

    const revoked = await new RedisSessionRevocationAdapter(manager).revoke(
      SESSION_ID,
      SEVEN_DAYS_SECONDS
    );

    expect(revoked).toEqual(ok(undefined));
    expect(manager.set.mock.calls).toEqual([
      [
        "customer-session-revoked:session-1",
        true,
        { ttl: SEVEN_DAYS_SECONDS, tags: ["customer-revoked-session"] },
      ],
    ]);
  });

  it.each([true, false])("answers %s as Redis does for the marker", async (stored) => {
    const manager = makeManager({ has: ok(stored) });

    const answered = await new RedisSessionRevocationAdapter(manager).isRevoked(SESSION_ID);

    expect(answered).toEqual(ok(stored));
    expect(manager.has.mock.calls).toEqual([["customer-session-revoked:session-1"]]);
  });

  it("returns the failure, and no answer, when Redis fails", async () => {
    const failed = err("CACHE_ERROR" as const);
    const adapter = new RedisSessionRevocationAdapter(makeManager({ set: failed, has: failed }));

    const revoked = await adapter.revoke(SESSION_ID, SEVEN_DAYS_SECONDS);
    const answered = await adapter.isRevoked(SESSION_ID);

    expect(revoked).toMatchObject({
      ok: false,
      error: { code: COMMON_ERRORS.TRANSIENT_FAILURE.code },
    });
    expect(answered).toMatchObject({
      ok: false,
      error: { code: COMMON_ERRORS.TRANSIENT_FAILURE.code },
    });
  });
});

describe("InMemorySessionRevocationAdapter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps the marker of a session until its TTL passes, and of no other session", async () => {
    const adapter = new InMemorySessionRevocationAdapter();
    await adapter.revoke(SESSION_ID, 60);

    const own = await adapter.isRevoked(SESSION_ID);
    const other = await adapter.isRevoked("session-2");
    vi.advanceTimersByTime(60_000);
    const afterTtl = await adapter.isRevoked(SESSION_ID);

    expect([own, other, afterTtl]).toEqual([ok(true), ok(false), ok(false)]);
  });
});
