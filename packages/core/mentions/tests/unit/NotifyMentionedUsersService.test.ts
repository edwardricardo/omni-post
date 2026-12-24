/**
 * @file NotifyMentionedUsersService.test.ts
 * @description Unit tests for NotifyMentionedUsersService — happy path with
 *   mentions, self-mention filtering, no mentions, the restriction to active Members of the
 *   author's Organization, and the failures of the member lookup and of the dispatch.
 * @layer infrastructure
 */
import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { ok, err } from "@shared/types";
import {
  NotifyMentionedUsersService,
  MENTION_CONTEXT,
} from "../../src/NotifyMentionedUsersService.js";
import type { LoggerPort, NotificationDispatchPort } from "@ports/core";
import type { UseCaseError } from "@core/application/UseCase.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import { CustomerUser, type CustomerUserProps } from "@core/domain/entities/CustomerUser.js";

const ACCOUNT_ID = "acc-uuid-001";
const OTHER_ACCOUNT_ID = "acc-uuid-999";

function makeMockDispatch(fails = false): NotificationDispatchPort {
  return {
    dispatch: vi.fn(async () =>
      fails
        ? err({ code: "INTERNAL_ERROR", message: "dispatch failed" } as unknown as UseCaseError)
        : ok({ id: "notif-uuid-001" })
    ),
  };
}

function makeMember(overrides: Partial<CustomerUserProps> = {}): CustomerUser {
  const moment = new Date("2026-01-01T00:00:00.000Z");
  return CustomerUser.reconstitute({
    id: "user-uuid-002",
    accountId: ACCOUNT_ID,
    email: "member@example.com",
    passwordHash: "$argon2id$v=19$member-hash",
    firstName: "Mem",
    lastName: "Ber",
    roleId: "role-member",
    roleName: "MEMBER",
    roleLevel: 10,
    permissions: new Set<string>(),
    isActive: true,
    isEmailVerified: true,
    mfaEnabled: false,
    joinedAt: moment,
    createdAt: moment,
    updatedAt: moment,
    ...overrides,
  });
}

/** The Organization's Members: Bob and Carol, whom the base text names, and Alice, its author. */
const MEMBERS = [
  makeMember(),
  makeMember({ id: "user-uuid-003" }),
  makeMember({ id: "user-uuid-001" }),
];

/** Answers the Members of the Organization asked for, as the real repository does. */
function makeMemberRepo(members: readonly CustomerUser[] = MEMBERS): CustomerUserRepository {
  return {
    findByAccountId: vi.fn(async (accountId: string) =>
      members.filter((member) => member.accountId === accountId)
    ),
  } as unknown as CustomerUserRepository;
}

function makeLogger(): LoggerPort {
  return { warn: vi.fn(), error: vi.fn() };
}

/** The recipient of each dispatch, in the order they were sent. */
function recipientsOf(dispatch: NotificationDispatchPort): string[] {
  return vi.mocked(dispatch.dispatch).mock.calls.map(([input]) => input.recipientId);
}

// MentionParser format: @[DisplayName](customerUserId)
const BASE_INPUT = {
  text: "Hey @[Bob](user-uuid-002) and @[Carol](user-uuid-003), please review this!",
  accountId: ACCOUNT_ID,
  mentionedById: "user-uuid-001",
  mentionedByName: "Alice",
  context: MENTION_CONTEXT.CONVERSATION_NOTE,
  contextId: "conv-uuid-001",
};

describe("NotifyMentionedUsersService", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns notification ids for each uniquely mentioned user", async () => {
    const svc = new NotifyMentionedUsersService(makeMockDispatch(), makeMemberRepo(), makeLogger());
    const ids = await svc.notify(BASE_INPUT);
    assert.strictEqual(ids.length, 2);
    assert.ok(ids.every((id) => id.length > 0));
  });

  it("returns an empty array when no @mentions are present in the text", async () => {
    const svc = new NotifyMentionedUsersService(makeMockDispatch(), makeMemberRepo(), makeLogger());
    const ids = await svc.notify({ ...BASE_INPUT, text: "No mentions here." });
    assert.strictEqual(ids.length, 0);
  });

  it("filters out self-mentions so the author is not notified", async () => {
    // author (mentionedById = user-uuid-001) mentions themselves + one other
    const dispatch = makeMockDispatch();
    const svc = new NotifyMentionedUsersService(dispatch, makeMemberRepo(), makeLogger());
    await svc.notify({
      ...BASE_INPUT,
      text: "@[Alice](user-uuid-001) check this out @[Bob](user-uuid-002)",
    });
    assert.deepStrictEqual(recipientsOf(dispatch), ["user-uuid-002"]);
  });

  it("skips failed dispatches and does not include them in the result array", async () => {
    const svc = new NotifyMentionedUsersService(
      makeMockDispatch(true),
      makeMemberRepo(),
      makeLogger()
    );
    const ids = await svc.notify(BASE_INPUT);
    assert.strictEqual(ids.length, 0);
  });

  it("notifies only the Member of the author's Organization when the text also names a Member of another", async () => {
    const dispatch = makeMockDispatch();
    const members = makeMemberRepo([
      makeMember(),
      makeMember({ id: "user-uuid-003", accountId: OTHER_ACCOUNT_ID }),
    ]);
    const svc = new NotifyMentionedUsersService(dispatch, members, makeLogger());

    await svc.notify(BASE_INPUT);

    assert.deepStrictEqual(recipientsOf(dispatch), ["user-uuid-002"]);
  });

  it("returns an empty array and notifies nobody when the text names only a Member of another Organization", async () => {
    const dispatch = makeMockDispatch();
    const members = makeMemberRepo([makeMember({ accountId: OTHER_ACCOUNT_ID })]);
    const svc = new NotifyMentionedUsersService(dispatch, members, makeLogger());

    const ids = await svc.notify({ ...BASE_INPUT, text: "@[Bob](user-uuid-002) look" });

    assert.deepStrictEqual(ids, []);
    assert.deepStrictEqual(recipientsOf(dispatch), []);
  });

  it("does not notify an inactive Member of the author's Organization", async () => {
    const dispatch = makeMockDispatch();
    const members = makeMemberRepo([
      makeMember({ isActive: false }),
      makeMember({ id: "user-uuid-003" }),
    ]);
    const svc = new NotifyMentionedUsersService(dispatch, members, makeLogger());

    await svc.notify(BASE_INPUT);

    assert.deepStrictEqual(recipientsOf(dispatch), ["user-uuid-003"]);
  });

  it("asks once for the Members of the author's Organization, however many ids the text names", async () => {
    const members = makeMemberRepo();
    const svc = new NotifyMentionedUsersService(makeMockDispatch(), members, makeLogger());

    await svc.notify(BASE_INPUT);

    assert.deepStrictEqual(vi.mocked(members.findByAccountId).mock.calls, [[ACCOUNT_ID]]);
  });

  it("returns an empty array, notifies nobody and logs the failure when the member lookup rejects", async () => {
    const dispatch = makeMockDispatch();
    const logger = makeLogger();
    const failure = new Error("connection lost");
    const members = {
      findByAccountId: vi.fn(async () => Promise.reject(failure)),
    } as unknown as CustomerUserRepository;
    const svc = new NotifyMentionedUsersService(dispatch, members, logger);

    const ids = await svc.notify(BASE_INPUT);

    assert.deepStrictEqual(ids, []);
    assert.deepStrictEqual(recipientsOf(dispatch), []);
    assert.deepStrictEqual(vi.mocked(logger.warn).mock.calls, [
      [
        {
          err: failure,
          accountId: ACCOUNT_ID,
          layer: "application",
          operation: "notifyMentionedUsers.readMembers",
        },
        "Mentioned Members not notified: the member lookup failed",
      ],
    ]);
  });
});
