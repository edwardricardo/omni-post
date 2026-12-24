/**
 * @file InviteTeamMemberUseCase.test.ts
 * @description Unit tests for InviteTeamMemberUseCase — happy path, duplicate
 *   member conflict (both the pre-flight lookup and the database's own unique
 *   constraint), role not-found, the owner role refused, the inviter named from its own
 *   row in the e-mail, and the write-failure branch. The repository
 *   double offers only the intention-named commands the port actually exposes,
 *   so an invitation that still reached for a whole-entity snapshot writer would
 *   fail here rather than pass silently.
 * @layer infrastructure
 */

import { describe, it, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { ok, err } from "@shared/types";
import { InviteTeamMemberUseCase } from "../../src/InviteTeamMemberUseCase.js";
import type { CustomerUserRepository } from "@core/domain/repositories/CustomerUserRepository.js";
import type { CustomerRoleRepository } from "@core/domain/repositories/CustomerRoleRepository.js";
import type { CustomerRoleSnapshot } from "@core/domain/repositories/CustomerRoleRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type {
  TeamInvitationEmailData,
  TeamInvitationMailer,
} from "@core/domain/repositories/TeamInvitationMailer.js";
import { CustomerUser } from "@core/domain/entities/CustomerUser.js";
import { USE_CASE_ERRORS } from "@core/application/UseCase.js";
import { DomainError } from "@core/domain/errors/index.js";

const ACCOUNT_ID = "acc-0000-0000-0000-team";
const ROLE_SNAPSHOT: CustomerRoleSnapshot = {
  roleId: "role-0001",
  roleName: "MEMBER",
  roleLevel: 10,
  permissions: new Set(["posts:read", "posts:write"]),
};

const OWNER_SNAPSHOT: CustomerRoleSnapshot = {
  roleId: "role-owner",
  roleName: "OWNER",
  roleLevel: 100,
  permissions: new Set(["member:invite"]),
};

const INVITER_ID = "inviter-0001";

const passthroughUow: UnitOfWork = {
  executeInTransaction: async (fn) => fn(),
  executeResultInTransaction: async (fn) => fn(),
};

/** The typed failures `create` can answer, as the port declares them. */
type CreateFailure = "EMAIL_EXISTS" | "INTERNAL_ERROR";

function makeMockUserRepo(
  opts: {
    existingMember?: boolean;
    createFails?: CreateFailure;
    inviter?: CustomerUser;
  } = {}
): CustomerUserRepository {
  const { existingMember = false, createFails, inviter } = opts;
  return {
    findByEmail: vi.fn(async () =>
      existingMember
        ? ok({ id: "existing-user-id" })
        : err(new DomainError("not found", "NOT_FOUND"))
    ),
    create: vi.fn(async () => (createFails ? err(createFails) : ok(undefined))),
    findById: vi.fn(async (id: string) =>
      inviter?.id === id ? ok(inviter) : err(new DomainError("not found", "NOT_FOUND"))
    ),
    findByEmailAcrossAccounts: vi.fn(async () => []),
    listByAccount: vi.fn(async () => ok([])),
  } as unknown as CustomerUserRepository;
}

function makeMockRoleRepo(roleFound = true, snapshot = ROLE_SNAPSHOT): CustomerRoleRepository {
  return {
    getSnapshotByName: vi.fn(async () =>
      roleFound ? ok(snapshot) : err(new DomainError("Role not found", "NOT_FOUND"))
    ),
    listAll: vi.fn(async () => []),
  } as unknown as CustomerRoleRepository;
}

function makeInviter(): CustomerUser {
  const moment = new Date("2026-01-01T00:00:00.000Z");
  return CustomerUser.reconstitute({
    id: INVITER_ID,
    accountId: ACCOUNT_ID,
    email: "inviter@example.com",
    passwordHash: "$argon2id$v=19$inviter-hash",
    firstName: "Grace",
    lastName: "Hopper",
    roleId: OWNER_SNAPSHOT.roleId,
    roleName: OWNER_SNAPSHOT.roleName,
    roleLevel: OWNER_SNAPSHOT.roleLevel,
    permissions: OWNER_SNAPSHOT.permissions,
    isActive: true,
    isEmailVerified: true,
    mfaEnabled: false,
    joinedAt: moment,
    createdAt: moment,
    updatedAt: moment,
  });
}

/** A mailer, and the data of the e-mail it is handed after the invitation is answered. */
function makeMailer(): { mailer: TeamInvitationMailer; sent: Promise<TeamInvitationEmailData> } {
  let deliver: (data: TeamInvitationEmailData) => void = () => undefined;
  const sent = new Promise<TeamInvitationEmailData>((resolve) => {
    deliver = resolve;
  });
  const mailer: TeamInvitationMailer = {
    sendTeamInvitation: vi.fn(async (_to: string, data: TeamInvitationEmailData) => {
      deliver(data);
      return ok(undefined);
    }),
  };
  return { mailer, sent };
}

const BASE_INPUT = {
  accountId: ACCOUNT_ID,
  email: "newmember@example.com",
  name: "Alice Smith",
  role: "MEMBER",
};

describe("InviteTeamMemberUseCase", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns the new member id when the invitation is created successfully", async () => {
    const userRepo = makeMockUserRepo();
    const roleRepo = makeMockRoleRepo();
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);
    const r = await uc.execute(BASE_INPUT);
    assert.ok(r.ok, `expected ok: ${r.ok ? "" : r.error.message}`);
    assert.ok(r.value.length > 0);
  });

  it("creates the stub through the creation command, never a snapshot write", async () => {
    const userRepo = makeMockUserRepo();
    const roleRepo = makeMockRoleRepo();
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);

    const r = await uc.execute(BASE_INPUT);

    assert.ok(r.ok, `expected ok: ${r.ok ? "" : r.error.message}`);
    const create = vi.mocked(userRepo.create);
    assert.strictEqual(create.mock.calls.length, 1, "the invitation must issue exactly one write");
    const [entity, passwordHash] = create.mock.calls[0]!;
    assert.strictEqual(
      entity.id,
      r.value,
      "the row created must be the one whose id the caller is handed"
    );
    assert.strictEqual(
      passwordHash,
      "",
      "the invitee has no credential yet, and the stub must be passed explicitly rather than read off the entity"
    );
    assert.ok(
      entity.inviteToken !== undefined && entity.inviteToken.length > 0,
      "the stub must carry the invitation token that lets the invitee complete it"
    );
  });

  it("returns CONFLICT when a member with that email already exists in the account", async () => {
    const userRepo = makeMockUserRepo({ existingMember: true });
    const roleRepo = makeMockRoleRepo();
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);
    const r = await uc.execute(BASE_INPUT);
    assert.ok(!r.ok);
    assert.strictEqual(r.error.code, USE_CASE_ERRORS.CONFLICT);
  });

  it("returns CONFLICT when the write itself reports the address already taken", async () => {
    const userRepo = makeMockUserRepo({ createFails: "EMAIL_EXISTS" });
    const roleRepo = makeMockRoleRepo();
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);

    const r = await uc.execute(BASE_INPUT);

    assert.ok(!r.ok);
    assert.strictEqual(
      r.error.code,
      USE_CASE_ERRORS.CONFLICT,
      "a duplicate the pre-flight lookup missed is still a duplicate, not an internal fault — the pre-flight narrows the race, the unique constraint closes it"
    );
  });

  it("returns INTERNAL_ERROR when the write fails for any other reason", async () => {
    const userRepo = makeMockUserRepo({ createFails: "INTERNAL_ERROR" });
    const roleRepo = makeMockRoleRepo();
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);

    const r = await uc.execute(BASE_INPUT);

    assert.ok(!r.ok);
    assert.strictEqual(
      r.error.code,
      USE_CASE_ERRORS.INTERNAL_ERROR,
      "the conflict branch must not swallow every write failure — the two classes stay distinguishable"
    );
  });

  it("returns VALIDATION_FAILED when the requested role does not exist", async () => {
    const userRepo = makeMockUserRepo();
    const roleRepo = makeMockRoleRepo(false);
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);
    const r = await uc.execute({ ...BASE_INPUT, role: "NONEXISTENT_ROLE" });
    assert.ok(!r.ok);
    assert.strictEqual(r.error.code, USE_CASE_ERRORS.VALIDATION_FAILED);
  });

  it("returns VALIDATION_FAILED and creates nobody when the invitation names the owner role", async () => {
    const userRepo = makeMockUserRepo();
    const roleRepo = makeMockRoleRepo(true, OWNER_SNAPSHOT);
    const uc = new InviteTeamMemberUseCase(userRepo, roleRepo, passthroughUow);

    const r = await uc.execute({ ...BASE_INPUT, role: "OWNER" });

    assert.ok(!r.ok);
    assert.strictEqual(r.error.code, USE_CASE_ERRORS.VALIDATION_FAILED);
    assert.strictEqual(vi.mocked(userRepo.create).mock.calls.length, 0);
  });

  it("names the inviter in the e-mail by the name its own row holds", async () => {
    const userRepo = makeMockUserRepo({ inviter: makeInviter() });
    const { mailer, sent } = makeMailer();
    const uc = new InviteTeamMemberUseCase(userRepo, makeMockRoleRepo(), passthroughUow, mailer);

    await uc.execute({ ...BASE_INPUT, invitedBy: INVITER_ID });

    assert.strictEqual((await sent).inviterName, "Grace Hopper");
  });
});
