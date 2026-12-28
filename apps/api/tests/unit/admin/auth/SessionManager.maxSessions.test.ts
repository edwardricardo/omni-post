/**
 * @file SessionManager.maxSessions.test.ts
 * @description Holds the limit of an administrator's concurrent sessions: `SessionManager` runs for
 *   real over the stateful fake of the Prisma client, so its predicate, its order and its write are
 *   read back from stored rows.
 * @layer infrastructure
 */
import { describe, it, expect, beforeEach } from "vitest";
import { ADMIN_SESSION_REVOKE_REASONS } from "@core/domain/repositories/AdminSessionRepository.js";
import { SessionManager } from "../../../../src/admin/auth/SessionManager.js";
import { TokenService } from "../../../../src/admin/auth/TokenService.js";
import {
  createStatefulAdminUserPrismaFake,
  type FakeAdminSessionRow,
  type StatefulAdminUserPrismaFake,
} from "../../helpers/statefulAdminUserPrismaFake.js";

const ADMIN_ID = "admin-max-sessions";
const HOUR_MS = 3_600_000;

describe("SessionManager.enforceMaxSessions", () => {
  let fake: StatefulAdminUserPrismaFake;
  let manager: SessionManager;

  /** Stores an active session last used `hoursAgo` hours ago. */
  function seedSession(
    id: string,
    hoursAgo: number,
    overrides: Partial<FakeAdminSessionRow> = {}
  ): void {
    const lastActivityAt = new Date(Date.now() - hoursAgo * HOUR_MS);
    fake.seedSession({ id, userId: ADMIN_ID, lastActivityAt, ...overrides });
  }

  /** The administrator's sessions that are still active, by id. */
  function activeSessions(): string[] {
    return fake
      .readSessions(ADMIN_ID)
      .filter((session) => session.isActive)
      .map((session) => session.id)
      .sort();
  }

  beforeEach(() => {
    fake = createStatefulAdminUserPrismaFake();
    manager = new SessionManager(fake.client, new TokenService());
  });

  it("ends the least recently used session, with its reason, when the administrator holds the maximum", async () => {
    seedSession("used-now", 0);
    seedSession("used-longest-ago", 5);
    seedSession("used-an-hour-ago", 1);

    await manager.enforceMaxSessions(ADMIN_ID, 3);

    expect(activeSessions()).toEqual(["used-an-hour-ago", "used-now"]);
    const ended = fake.readSessions(ADMIN_ID).find((session) => session.id === "used-longest-ago");
    expect(ended?.revokeReason).toBe(ADMIN_SESSION_REVOKE_REASONS.MAX_SESSIONS_EXCEEDED);
  });

  it("ends no session when an expired one is what reaches the maximum", async () => {
    seedSession("used-now", 0);
    seedSession("used-an-hour-ago", 1);
    seedSession("expired", 5, { expiresAt: new Date(Date.now() - HOUR_MS) });

    await manager.enforceMaxSessions(ADMIN_ID, 3);

    expect(activeSessions()).toEqual(["expired", "used-an-hour-ago", "used-now"]);
  });
});
