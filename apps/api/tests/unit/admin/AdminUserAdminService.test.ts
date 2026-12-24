/**
 * @file AdminUserAdminService.test.ts
 * @description Unit tests for AdminUserAdminService, the reads of the administrators the admin
 *              console lists and looks up. The writes and their rules are proven by the suites of
 *              the administrators' use cases in `packages/core/auth/tests/unit/`.
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
import { ok, err } from "@shared/types";
import { AdminUserAdminService } from "../../../src/admin/AdminUserAdminService.js";
import type { AdminUserDto } from "@core/domain/repositories/ReadModelDtos.js";

function makeDto(overrides: Partial<AdminUserDto> = {}): AdminUserDto {
  return {
    id: "u-1",
    email: "a@test.com",
    name: "Admin A",
    role: "ADMIN",
    isActive: true,
    emailVerified: true,
    lastLoginAt: null,
    mfaEnabled: false,
    passwordHashAlgo: "argon2id",
    passwordChangedAt: new Date(0),
    mustChangePassword: false,
    failedLoginAttempts: 0,
    lockedUntil: null,
    lockReason: null,
    maxConcurrentSessions: 5,
    timezone: null,
    locale: null,
    department: null,
    team: null,
    avatarUrl: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  };
}

function makeService(users: AdminUserDto[]): AdminUserAdminService {
  return new AdminUserAdminService({
    findAll: async () => users,
    findById: async (id) => {
      const found = users.find((user) => user.id === id);
      return found ? ok(found) : err("NOT_FOUND");
    },
  });
}

describe("AdminUserAdminService", () => {
  it("lists active and inactive administrators", async () => {
    const users = [makeDto(), makeDto({ id: "u-2", isActive: false })];

    expect(await makeService(users).list()).toEqual(users);
  });

  it("returns the administrator with the id, and NOT_FOUND when none has it", async () => {
    const service = makeService([makeDto()]);

    expect(await service.findById("u-1")).toEqual(ok(makeDto()));
    expect(await service.findById("nope")).toEqual(err("NOT_FOUND"));
  });
});
