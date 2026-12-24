/**
 * @file CreateAdministratorUseCase.test.ts
 * @description Unit tests for CreateAdministratorUseCase: the administrator it leaves in the store,
 *   the audit record that names who created it, and the refusals that leave nothing behind.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { COMMON_ERRORS } from "@shared/types";
import { AUDIT_ACTOR_TYPE } from "@core/domain/repositories/AuditLogRepository.js";
import {
  CreateAdministratorUseCase,
  type CreateAdministratorInput,
} from "../../src/CreateAdministratorUseCase.js";
import {
  ACTOR_ID,
  GENERATED_PASSWORD,
  makeAdministrator,
  makeManagementStore,
  type ManagementStore,
} from "./administratorManagementDoubles.js";
import { expectFailure, expectSuccess } from "./useCaseDoubles.js";

const SUPPLIED_PASSWORD = "Fixture-Supplied-Pw-3x!";

function makeInput(overrides: Partial<CreateAdministratorInput> = {}): CreateAdministratorInput {
  return {
    actorId: ACTOR_ID,
    email: "New.Admin@example.com",
    name: "New Admin",
    role: "SUPPORT",
    ...overrides,
  };
}

function makeUseCase(store: ManagementStore): CreateAdministratorUseCase {
  return new CreateAdministratorUseCase(
    store.administrators,
    store.roles,
    store.auditLog,
    store.passwordHasher,
    store.passwordGenerator,
    store.unitOfWork
  );
}

describe("CreateAdministratorUseCase", () => {
  it("writes one audit record with the acting administrator as actor when it creates one", async () => {
    const store = makeManagementStore();

    const created = expectSuccess(await makeUseCase(store).execute(makeInput()));

    expect(store.state().audit).toEqual([
      {
        action: "ADMINISTRATOR_CREATED",
        actorType: AUDIT_ACTOR_TYPE.ADMIN,
        userId: ACTOR_ID,
        resource: "AdminUser",
        resourceId: created.administrator.id,
        details: { changedFields: ["email", "name", "role"] },
        success: true,
      },
    ]);
  });

  it("creates nothing when the role name does not resolve", async () => {
    const store = makeManagementStore();

    const error = expectFailure(
      await makeUseCase(store).execute(makeInput({ role: "NOT_A_ROLE" }))
    );

    expect(error.code).toBe(COMMON_ERRORS.VALIDATION_FAILED.code);
    expect(store.state().administrators).toEqual([]);
    expect(store.state().audit).toEqual([]);
  });

  it("creates nothing when the role name is empty", async () => {
    const store = makeManagementStore();

    const error = expectFailure(await makeUseCase(store).execute(makeInput({ role: "" })));

    expect(error.code).toBe(COMMON_ERRORS.VALIDATION_FAILED.code);
    expect(store.state().administrators).toEqual([]);
  });

  it("keeps no administrator when the audit record cannot be written", async () => {
    const auditFailure = new Error("fixture: the audit log refused the write");
    const store = makeManagementStore({ auditFailure });

    const error = expectFailure(await makeUseCase(store).execute(makeInput()));

    expect(error.code).toBe(COMMON_ERRORS.INTERNAL_ERROR.code);
    expect(error.originalError).toBe(auditFailure);
    expect(store.state().administrators).toEqual([]);
  });

  it("returns a conflict and creates nothing when the e-mail is taken", async () => {
    const taken = makeAdministrator({ email: "new.admin@example.com" });
    const store = makeManagementStore({ administrators: [taken] });

    const error = expectFailure(await makeUseCase(store).execute(makeInput()));

    expect(error.code).toBe(COMMON_ERRORS.CONFLICT.code);
    expect(store.state().administrators).toHaveLength(1);
  });

  it.each([
    { source: "generated", password: undefined, expected: GENERATED_PASSWORD },
    { source: "supplied", password: SUPPLIED_PASSWORD, expected: SUPPLIED_PASSWORD },
  ])(
    "returns the $source password once and marks the administrator to change it",
    async ({ password, expected }) => {
      const store = makeManagementStore();

      const created = expectSuccess(
        await makeUseCase(store).execute(makeInput(password === undefined ? {} : { password }))
      );

      expect(created.temporaryPassword).toBe(expected);
      expect(store.state().administrators).toMatchObject([
        {
          email: "new.admin@example.com",
          role: "SUPPORT",
          mustChangePassword: true,
          passwordHash: `hash-of-${expected.length}-chars`,
        },
      ]);
    }
  );

  it("puts neither the password nor its hash in the audit record", async () => {
    const store = makeManagementStore();

    await makeUseCase(store).execute(makeInput({ password: SUPPLIED_PASSWORD }));

    const recorded = JSON.stringify(store.state().audit);
    expect(recorded).toContain("ADMINISTRATOR_CREATED");
    expect(recorded).not.toContain(SUPPLIED_PASSWORD);
    expect(recorded).not.toContain("hash-of-");
  });

  it("returns an internal error when the commit fails", async () => {
    const commitFailure = new Error("fixture: the commit failed");
    const store = makeManagementStore({ commitFailure });

    const error = expectFailure(await makeUseCase(store).execute(makeInput()));

    expect(error.code).toBe(COMMON_ERRORS.INTERNAL_ERROR.code);
    expect(error.originalError).toBe(commitFailure);
  });
});
