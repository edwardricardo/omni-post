/**
 * @file ReactivateAdministratorUseCase.test.ts
 * @description Unit tests for ReactivateAdministratorUseCase: the reactivation, the audit record
 *   that names who did it, and the refusals.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { COMMON_ERRORS } from "@shared/types";
import { AUDIT_ACTOR_TYPE } from "@core/domain/repositories/AuditLogRepository.js";
import { ReactivateAdministratorUseCase } from "../../src/ReactivateAdministratorUseCase.js";
import {
  ACTOR_ID,
  makeAdministrator,
  makeManagementStore,
  type ManagementStore,
} from "./administratorManagementDoubles.js";
import { expectFailure, expectSuccess } from "./useCaseDoubles.js";

const TARGET = makeAdministrator({ isActive: false });
const COMMAND = { actorId: ACTOR_ID, administratorId: TARGET.id };

function makeUseCase(store: ManagementStore): ReactivateAdministratorUseCase {
  return new ReactivateAdministratorUseCase(store.administrators, store.auditLog, store.unitOfWork);
}

describe("ReactivateAdministratorUseCase", () => {
  it("writes one audit record with the acting administrator as actor when it reactivates one", async () => {
    const store = makeManagementStore({ administrators: [TARGET] });

    const reactivated = expectSuccess(await makeUseCase(store).execute(COMMAND));

    expect(reactivated.isActive).toBe(true);
    expect(store.state().audit).toEqual([
      {
        action: "ADMINISTRATOR_REACTIVATED",
        actorType: AUDIT_ACTOR_TYPE.ADMIN,
        userId: ACTOR_ID,
        resource: "AdminUser",
        resourceId: TARGET.id,
        details: { changedFields: ["isActive"] },
        success: true,
      },
    ]);
  });

  it("keeps the administrator inactive when the audit record cannot be written", async () => {
    const auditFailure = new Error("fixture: the audit log refused the write");
    const store = makeManagementStore({ administrators: [TARGET], auditFailure });

    const error = expectFailure(await makeUseCase(store).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.INTERNAL_ERROR.code);
    expect(error.originalError).toBe(auditFailure);
    expect(store.state().administrators).toMatchObject([TARGET]);
  });

  it("returns a conflict when the administrator is already active", async () => {
    const store = makeManagementStore({ administrators: [makeAdministrator()] });

    const error = expectFailure(await makeUseCase(store).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.CONFLICT.code);
    expect(store.state().audit).toEqual([]);
  });

  it("returns not found when no administrator has the id", async () => {
    const error = expectFailure(await makeUseCase(makeManagementStore()).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.NOT_FOUND.code);
  });
});
