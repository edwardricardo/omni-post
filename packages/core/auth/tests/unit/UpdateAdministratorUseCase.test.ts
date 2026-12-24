/**
 * @file UpdateAdministratorUseCase.test.ts
 * @description Unit tests for UpdateAdministratorUseCase: the fields it changes, the audit record
 *   that names who changed which of them, and the refusals that leave the administrator as it was.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { COMMON_ERRORS } from "@shared/types";
import { AUDIT_ACTOR_TYPE } from "@core/domain/repositories/AuditLogRepository.js";
import { UpdateAdministratorUseCase } from "../../src/UpdateAdministratorUseCase.js";
import {
  ACTOR_ID,
  makeAdministrator,
  makeManagementStore,
  type ManagementStore,
} from "./administratorManagementDoubles.js";
import { expectFailure, expectSuccess } from "./useCaseDoubles.js";

const TARGET = makeAdministrator();

function makeUseCase(store: ManagementStore): UpdateAdministratorUseCase {
  return new UpdateAdministratorUseCase(
    store.administrators,
    store.roles,
    store.auditLog,
    store.unitOfWork
  );
}

describe("UpdateAdministratorUseCase", () => {
  it("writes one audit record with the acting administrator and the names of the changed fields", async () => {
    const store = makeManagementStore({ administrators: [TARGET] });

    const updated = expectSuccess(
      await makeUseCase(store).execute({
        actorId: ACTOR_ID,
        administratorId: TARGET.id,
        changes: { name: "Renamed", email: TARGET.email, role: "SUPPORT", department: "Sales" },
      })
    );

    expect(updated).toMatchObject({ name: "Renamed", role: "SUPPORT", department: "Sales" });
    expect(store.state().audit).toEqual([
      {
        action: "ADMINISTRATOR_UPDATED",
        actorType: AUDIT_ACTOR_TYPE.ADMIN,
        userId: ACTOR_ID,
        resource: "AdminUser",
        resourceId: TARGET.id,
        details: { changedFields: ["name", "role", "department"] },
        success: true,
      },
    ]);
  });

  it("changes nothing when the role name does not resolve", async () => {
    const store = makeManagementStore({ administrators: [TARGET] });

    const error = expectFailure(
      await makeUseCase(store).execute({
        actorId: ACTOR_ID,
        administratorId: TARGET.id,
        changes: { name: "Renamed", role: "NOT_A_ROLE" },
      })
    );

    expect(error.code).toBe(COMMON_ERRORS.VALIDATION_FAILED.code);
    expect(store.state().administrators).toMatchObject([TARGET]);
    expect(store.state().audit).toEqual([]);
  });

  it("keeps the administrator as it was when the audit record cannot be written", async () => {
    const auditFailure = new Error("fixture: the audit log refused the write");
    const store = makeManagementStore({ administrators: [TARGET], auditFailure });

    const error = expectFailure(
      await makeUseCase(store).execute({
        actorId: ACTOR_ID,
        administratorId: TARGET.id,
        changes: { role: "SUPER_ADMIN" },
      })
    );

    expect(error.code).toBe(COMMON_ERRORS.INTERNAL_ERROR.code);
    expect(error.originalError).toBe(auditFailure);
    expect(store.state().administrators).toMatchObject([TARGET]);
  });

  it("returns a conflict when another administrator holds the e-mail", async () => {
    const other = makeAdministrator({ id: "admin-other-001", email: "other@example.com" });
    const store = makeManagementStore({ administrators: [TARGET, other] });

    const error = expectFailure(
      await makeUseCase(store).execute({
        actorId: ACTOR_ID,
        administratorId: TARGET.id,
        changes: { email: other.email },
      })
    );

    expect(error.code).toBe(COMMON_ERRORS.CONFLICT.code);
    expect(store.state().administrators).toMatchObject([TARGET, other]);
  });

  it("returns not found when no administrator has the id", async () => {
    const store = makeManagementStore();

    const error = expectFailure(
      await makeUseCase(store).execute({
        actorId: ACTOR_ID,
        administratorId: "admin-missing",
        changes: { name: "Renamed" },
      })
    );

    expect(error.code).toBe(COMMON_ERRORS.NOT_FOUND.code);
  });
});
