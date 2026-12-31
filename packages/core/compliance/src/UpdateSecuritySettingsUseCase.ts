/**
 * @file UpdateSecuritySettingsUseCase.ts
 * @description Saves the security settings an administrator changed in the portal. Each policy is
 *   held to its range, and the IP allowlist to two rules: every entry is an IP address or a CIDR
 *   range, and a list that is turned on, or changed while it is on, covers the address the change
 *   comes from, so no administrator can shut the administration to themselves.
 * @layer application
 */

import {
  COMMON_ERRORS,
  RegisteredError,
  SECURITY_ERRORS,
  err,
  ok,
  type Result,
} from "@shared/types";
import type { AuditLogRepository } from "@core/domain/repositories/AuditLogRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type {
  AllowlistState,
  SecuritySettings,
  SecuritySettingsRepository,
} from "@core/domain/repositories/SecuritySettingsRepository.js";
import { allowlistCovers, invalidEntryPosition, type AddressRanges } from "./addressAllowlist.js";
import { changeSecuritySettings } from "./changeSecuritySettings.js";

/** The settings an administrator may change; an absent one stays as it is. */
export type SecuritySettingsChanges = Partial<
  Omit<SecuritySettings, "id" | "updatedAt" | "updatedBy">
>;

/** One save: what changes, who makes it and from which address, as the API resolved it. */
export interface UpdateSecuritySettingsInput {
  readonly changes: SecuritySettingsChanges;
  readonly updatedBy: string;
  readonly callerAddress: string;
}

/** The least and the greatest value of each policy that is a number. */
const RANGES = {
  sessionTimeoutMinutes: [15, 10_080],
  maxLoginAttempts: [3, 20],
  passwordMinLength: [6, 128],
} as const satisfies Partial<Record<keyof SecuritySettings, readonly [number, number]>>;

/** Whether every number among the changes is inside its policy's range. */
function areInRange(changes: SecuritySettingsChanges): boolean {
  return Object.entries(RANGES).every(([policy, [least, greatest]]) => {
    const value = changes[policy as keyof typeof RANGES];
    return value === undefined || (value >= least && value <= greatest);
  });
}

/** Whether the changes leave the allowlist other than it is. */
function changesAllowlist(read: AllowlistState, resulting: AllowlistState): boolean {
  return (
    read.ipAllowlistEnabled !== resulting.ipAllowlistEnabled ||
    read.ipAllowlist.length !== resulting.ipAllowlist.length ||
    read.ipAllowlist.some((entry, index) => entry !== resulting.ipAllowlist[index])
  );
}

/**
 * @class UpdateSecuritySettingsUseCase
 * @description Saves the security settings.
 */
export class UpdateSecuritySettingsUseCase {
  constructor(
    private readonly settings: SecuritySettingsRepository,
    private readonly auditLog: Pick<AuditLogRepository, "create">,
    private readonly ranges: AddressRanges,
    private readonly unitOfWork: UnitOfWork
  ) {}

  /**
   * @method execute
   * @description Checks the changes, then stores them with their audit record. The allowlist is
   *   judged as it would be stored, the changes laid over the row as it was read, and a list
   *   another save replaced since that read is not overwritten.
   * @param input - The changes, the administrator and the address they come from
   * @returns The stored settings; VALIDATION_FAILED for a policy outside its range;
   *   IP_ALLOWLIST_ENTRY_INVALID with the entry's position; IP_ALLOWLIST_EXCLUDES_CALLER with the
   *   address the API saw; or the error of `changeSecuritySettings`. Every error but
   *   SECURITY_SETTINGS_OUTCOME_UNKNOWN means that nothing was stored
   */
  async execute({
    changes,
    updatedBy,
    callerAddress,
  }: UpdateSecuritySettingsInput): Promise<Result<SecuritySettings, RegisteredError>> {
    if (!areInRange(changes)) {
      return err(RegisteredError.of(COMMON_ERRORS.VALIDATION_FAILED));
    }
    const position = invalidEntryPosition(this.ranges, changes.ipAllowlist ?? []);
    if (position !== undefined) {
      return err(RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_ENTRY_INVALID, { position }));
    }

    const { settings, auditLog, unitOfWork } = this;
    return changeSecuritySettings({ settings, auditLog, unitOfWork }, (read) => {
      const resulting: AllowlistState = { ...read, ...changes };
      if (
        changesAllowlist(read, resulting) &&
        resulting.ipAllowlistEnabled &&
        !allowlistCovers(this.ranges, resulting.ipAllowlist, callerAddress)
      ) {
        return err(
          RegisteredError.of(SECURITY_ERRORS.IP_ALLOWLIST_EXCLUDES_CALLER, {
            address: callerAddress,
          })
        );
      }
      return ok({
        fields: changes,
        action: "SECURITY_SETTINGS_UPDATED",
        severity: "MEDIUM",
        administratorId: updatedBy,
        details: changes,
      });
    });
  }
}
