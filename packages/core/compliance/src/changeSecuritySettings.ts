/**
 * @file changeSecuritySettings.ts
 * @description The one way the security settings are changed: in one transaction the row is read,
 *   the change is decided on what was read, the write lands only while the IP allowlist is still
 *   the one the decision read, and the audit record goes with it. The save from the portal and the
 *   operator's command both go through it, so neither can store a list the other replaced.
 * @layer application
 */

import { RegisteredError, SECURITY_ERRORS, err, ok, type Result } from "@shared/types";
import {
  AUDIT_ACTOR_TYPE,
  type AuditLogRepository,
} from "@core/domain/repositories/AuditLogRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type {
  SecuritySettings,
  SecuritySettingsRepository,
} from "@core/domain/repositories/SecuritySettingsRepository.js";

/** The id of the one row of an installation. */
const SETTINGS_ID = "security-singleton";

/** The stores a change reads and writes, and the transaction it runs in. */
export interface SecuritySettingsStores {
  readonly settings: SecuritySettingsRepository;
  readonly auditLog: Pick<AuditLogRepository, "create">;
  readonly unitOfWork: UnitOfWork;
}

/** The change a decision makes, and what its audit record says of it. */
export interface SecuritySettingsChange {
  readonly fields: Partial<Omit<SecuritySettings, "id" | "updatedAt" | "updatedBy">>;
  /** What was done, in the audit log's upper-case vocabulary. */
  readonly action: string;
  readonly severity: "MEDIUM" | "HIGH";
  /** The administrator who changes the settings; null for a change no person signed in to make. */
  readonly administratorId: string | null;
  readonly details: Readonly<Record<string, unknown>>;
}

/** Decides the change on the settings as they were read, or refuses it. */
export type SecuritySettingsDecision = (
  read: SecuritySettings
) => Result<SecuritySettingsChange, RegisteredError>;

/** A raised value as the cause of the error that reports it: only an `Error` is one. */
function asCause(raised: unknown): Error | undefined {
  return raised instanceof Error ? raised : undefined;
}

/** Reads the row, and creates it with every default when no settings were ever saved. */
async function readOrCreate(
  settings: SecuritySettingsRepository
): Promise<Result<SecuritySettings, RegisteredError>> {
  const read = await settings.findSingleton();
  if (!read.ok) return err(RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_READ_FAILED));
  if (read.value !== null) return ok(read.value);
  const created = await settings.createDefault(SETTINGS_ID);
  return created.ok
    ? created
    : err(RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_WRITE_FAILED));
}

/** Writes the audit record of a change, in the transaction of the write it records. */
async function record(
  auditLog: SecuritySettingsStores["auditLog"],
  { action, severity, administratorId, details }: SecuritySettingsChange,
  resourceId: string
): Promise<Result<void, RegisteredError>> {
  try {
    await auditLog.create({
      action,
      actorType: administratorId === null ? AUDIT_ACTOR_TYPE.SYSTEM : AUDIT_ACTOR_TYPE.ADMIN,
      ...(administratorId !== null && { userId: administratorId }),
      resource: "security_settings",
      resourceId,
      details: { category: "SECURITY", severity, ...details },
      success: true,
    });
    return ok(undefined);
  } catch (error: unknown) {
    return err(
      RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_AUDIT_WRITE_FAILED, {
        cause: asCause(error),
      })
    );
  }
}

/** The reads and writes of one change; any `err` rolls the transaction back. */
async function changeWithinTransaction(
  { settings, auditLog }: SecuritySettingsStores,
  decide: SecuritySettingsDecision
): Promise<Result<SecuritySettings, RegisteredError>> {
  const read = await readOrCreate(settings);
  if (!read.ok) return read;
  const decided = decide(read.value);
  if (!decided.ok) return decided;

  const { fields, administratorId } = decided.value;
  const written = await settings.updateWhileAllowlistIs(read.value.id, read.value, {
    ...fields,
    updatedBy: administratorId,
  });
  if (!written.ok) return err(RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_WRITE_FAILED));
  if (written.value === null) {
    return err(RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_CHANGED_SINCE_READ));
  }

  const recorded = await record(auditLog, decided.value, written.value.id);
  return recorded.ok ? ok(written.value) : recorded;
}

/**
 * @function changeSecuritySettings
 * @description Reads the settings, applies the change decided on them and records it, all in one
 *   transaction. Of two changes at once that decided on the same IP allowlist, one is stored and
 *   the other is refused with nothing written.
 * @param stores - The settings, the audit log and the Unit of Work
 * @param decide - Decides the change on the settings as they were read
 * @returns The stored settings; the decision's own error when it refuses;
 *   SECURITY_SETTINGS_CHANGED_SINCE_READ when the allowlist changed since the read;
 *   SECURITY_SETTINGS_READ_FAILED, SECURITY_SETTINGS_WRITE_FAILED or
 *   SECURITY_SETTINGS_AUDIT_WRITE_FAILED when a store fails, with nothing written; and
 *   SECURITY_SETTINGS_OUTCOME_UNKNOWN when the transaction itself does
 */
export async function changeSecuritySettings(
  stores: SecuritySettingsStores,
  decide: SecuritySettingsDecision
): Promise<Result<SecuritySettings, RegisteredError>> {
  try {
    return await stores.unitOfWork.executeResultInTransaction(() =>
      changeWithinTransaction(stores, decide)
    );
  } catch (error: unknown) {
    return err(
      RegisteredError.of(SECURITY_ERRORS.SECURITY_SETTINGS_OUTCOME_UNKNOWN, {
        cause: asCause(error),
      })
    );
  }
}
