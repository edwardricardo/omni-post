/**
 * @file TurnOffIpAllowlistUseCase.ts
 * @description Turns the IP allowlist off for an operator who has the server, when no
 *   administrator can reach the administration from an address the list covers. It never turns the
 *   list on.
 * @layer application
 */

import { RegisteredError, SECURITY_ERRORS, err, ok, type Result } from "@shared/types";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { SecuritySettingsRepository } from "@core/domain/repositories/SecuritySettingsRepository.js";
import { changeSecuritySettings } from "./changeSecuritySettings.js";

/** The task the audit record names as what turned the list off. */
const TASK = "turn-off-ip-allowlist";

/** What turning the list off left behind. */
export interface TurnOffIpAllowlistOutput {
  /** How many entries the list keeps for the day it is turned on again. */
  readonly entries: number;
}

/**
 * @class TurnOffIpAllowlistUseCase
 * @description Turns the IP allowlist off, keeps its entries, and records it with the system as
 *   the actor, since nobody signed in to do it.
 */
export class TurnOffIpAllowlistUseCase {
  constructor(
    private readonly settings: SecuritySettingsRepository,
    private readonly auditLog: Pick<AuditLogRepository, "create">,
    private readonly unitOfWork: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Turns the list off and writes its audit record in one transaction.
   * @returns How many entries the list keeps; IP_ALLOWLIST_ALREADY_OFF, of the conflict category,
   *   when there was nothing to turn off; or the error of `changeSecuritySettings`
   */
  async execute(): Promise<Result<TurnOffIpAllowlistOutput, RegisteredError>> {
    const { settings, auditLog, unitOfWork } = this;
    const changed = await changeSecuritySettings({ settings, auditLog, unitOfWork }, (read) =>
      read.ipAllowlistEnabled
        ? ok({
            fields: { ipAllowlistEnabled: false },
            action: "IP_ALLOWLIST_TURNED_OFF",
            severity: "HIGH",
            administratorId: null,
            details: { task: TASK },
          })
        : err(RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_ALREADY_OFF))
    );
    return changed.ok ? ok({ entries: changed.value.ipAllowlist.length }) : changed;
  }
}
