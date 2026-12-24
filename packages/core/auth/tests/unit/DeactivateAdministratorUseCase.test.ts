/**
 * @file DeactivateAdministratorUseCase.test.ts
 * @description Unit tests for DeactivateAdministratorUseCase: the deactivation, the sessions it
 *   closes and the audit record it writes, all kept or none, and the refusals, the last active
 *   super administrator's among them.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { AUTH_ERRORS, COMMON_ERRORS } from "@shared/types";
import { ADMIN_SESSION_REVOKE_REASONS } from "@core/domain/repositories/AdminSessionRepository.js";
import { AUDIT_ACTOR_TYPE } from "@core/domain/repositories/AuditLogRepository.js";
import { DeactivateAdministratorUseCase } from "../../src/DeactivateAdministratorUseCase.js";
import {
  ACTOR_ID,
  makeAdministrator,
  makeManagementStore,
  makeSession,
  type ManagementStore,
} from "./administratorManagementDoubles.js";
import { expectFailure, expectSuccess } from "./useCaseDoubles.js";

const TARGET = makeAdministrator();
const COMMAND = { actorId: ACTOR_ID, administratorId: TARGET.id };

function makeUseCase(store: ManagementStore): DeactivateAdministratorUseCase {
  return new DeactivateAdministratorUseCase(
    store.administrators,
    store.roles,
    store.sessions,
    store.auditLog,
    store.unitOfWork
  );
}

describe("DeactivateAdministratorUseCase", () => {
  it("writes one audit record with the acting administrator as actor when it deactivates one", async () => {
    const store = makeManagementStore({ administrators: [TARGET] });

    const deactivated = expectSuccess(await makeUseCase(store).execute(COMMAND));

    expect(deactivated.isActive).toBe(false);
    expect(store.state().audit).toEqual([
      {
        action: "ADMINISTRATOR_DEACTIVATED",
        actorType: AUDIT_ACTOR_TYPE.ADMIN,
        userId: ACTOR_ID,
        resource: "AdminUser",
        resourceId: TARGET.id,
        details: { changedFields: ["isActive"] },
        success: true,
      },
    ]);
  });

  it("closes every open session of the administrator and leaves the sessions of others open", async () => {
    const other = makeSession({ id: "session-other", userId: ACTOR_ID });
    const store = makeManagementStore({
      administrators: [TARGET],
      sessions: [makeSession(), makeSession({ id: "session-002" }), other],
    });

    expectSuccess(await makeUseCase(store).execute(COMMAND));

    const closed = {
      isActive: false,
      revokeReason: ADMIN_SESSION_REVOKE_REASONS.ACCOUNT_SUSPENDED,
    };
    expect(store.state().sessions).toEqual([
      makeSession(closed),
      makeSession({ id: "session-002", ...closed }),
      other,
    ]);
  });

  it("keeps the administrator active and its sessions open when the audit record cannot be written", async () => {
    const auditFailure = new Error("fixture: the audit log refused the write");
    const store = makeManagementStore({
      administrators: [TARGET],
      sessions: [makeSession()],
      auditFailure,
    });

    const error = expectFailure(await makeUseCase(store).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.INTERNAL_ERROR.code);
    expect(error.originalError).toBe(auditFailure);
    expect(store.state().administrators).toMatchObject([TARGET]);
    expect(store.state().sessions).toEqual([makeSession()]);
  });

  it("keeps the administrator active when its sessions cannot be closed", async () => {
    const sessionFailure = new Error("fixture: the sessions could not be written");
    const store = makeManagementStore({ administrators: [TARGET], sessionFailure });

    const error = expectFailure(await makeUseCase(store).execute(COMMAND));

    expect(error.code).toBe(AUTH_ERRORS.ADMINISTRATOR_SESSIONS_REVOKE_FAILED.code);
    expect(store.state().administrators).toMatchObject([TARGET]);
    expect(store.state().audit).toEqual([]);
  });

  it("refuses to deactivate the last active super administrator", async () => {
    const last = makeAdministrator({ role: "SUPER_ADMIN" });
    const inactive = makeAdministrator({ id: "admin-x", role: "SUPER_ADMIN", isActive: false });
    const store = makeManagementStore({ administrators: [last, inactive] });

    const error = expectFailure(await makeUseCase(store).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.FORBIDDEN.code);
    expect(store.state().administrators).toMatchObject([last, inactive]);
  });

  it("deactivates a super administrator while another one is active", async () => {
    const target = makeAdministrator({ role: "SUPER_ADMIN" });
    const other = makeAdministrator({ id: ACTOR_ID, role: "SUPER_ADMIN" });
    const store = makeManagementStore({ administrators: [target, other] });

    const deactivated = expectSuccess(await makeUseCase(store).execute(COMMAND));

    expect(deactivated).toMatchObject({ id: target.id, isActive: false });
  });

  it("returns a conflict when the administrator is already inactive", async () => {
    const store = makeManagementStore({ administrators: [makeAdministrator({ isActive: false })] });

    const error = expectFailure(await makeUseCase(store).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.CONFLICT.code);
  });

  it("returns not found when no administrator has the id", async () => {
    const error = expectFailure(await makeUseCase(makeManagementStore()).execute(COMMAND));

    expect(error.code).toBe(COMMON_ERRORS.NOT_FOUND.code);
  });
});
