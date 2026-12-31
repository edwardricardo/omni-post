/**
 * @file securitySettingsDoubles.ts
 * @description The stores the security settings' suites share: a settings row held in memory that
 *   applies a guarded write as the database does, a Unit of Work that gives the row back what it
 *   held when the work fails, and an audit log that keeps its records.
 * @layer infrastructure
 */
import { err, ok, type Result } from "@shared/types";
import type { AuditLogCreateInput } from "@core/domain/repositories/AuditLogRepository.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { AddressRanges } from "../../src/addressAllowlist.js";
import type {
  AllowlistState,
  SecuritySettings,
  SecuritySettingsRepository,
  SecuritySettingsStoreError,
} from "@core/domain/repositories/SecuritySettingsRepository.js";

/**
 * @description Builds a settings row with every policy at its default and the allowlist off.
 * @param overrides - The fields a case sets
 * @returns The row
 */
export function makeSecuritySettings(overrides: Partial<SecuritySettings> = {}): SecuritySettings {
  return {
    id: "security-singleton",
    require2FA: false,
    sessionTimeoutMinutes: 15,
    maxLoginAttempts: 5,
    passwordMinLength: 8,
    requireUppercase: false,
    requireSpecialChar: false,
    ipAllowlistEnabled: false,
    ipAllowlist: [],
    updatedAt: new Date("2026-01-01T00:00:00Z"),
    updatedBy: null,
    ...overrides,
  };
}

/**
 * Entries read by their text, for the suites whose subject is the decision and not the reading: an
 * IPv4 address, or a range that ends on an octet, which includes what starts as it does.
 */
export const textRanges: AddressRanges = {
  isRange: (entry) => /^\d+(\.\d+){3}(\/(8|16|24))?$/.test(entry),
  includes: (entry, address) => {
    const [network = "", prefix] = entry.split("/");
    if (prefix === undefined) return network === address;
    const octets = network.split(".").slice(0, Number(prefix) / 8);
    return address.startsWith(`${octets.join(".")}.`);
  },
};

/** The settings' store over one row. */
export class InMemorySecuritySettings implements SecuritySettingsRepository {
  /** What every read answers instead of the row, when a case sets it. */
  readFailure: SecuritySettingsStoreError | undefined;
  /** What every write answers instead of writing, when a case sets it. */
  writeFailure: SecuritySettingsStoreError | undefined;
  /** Runs between a read and what follows it, so a case can put another save there. */
  afterRead: () => void = () => undefined;

  constructor(public row: SecuritySettings | null = makeSecuritySettings()) {}

  /**
   * @method findSingleton
   * @description Reads the row, or answers the failure a case set.
   * @returns The row, `null` when none was saved, or the failure
   */
  async findSingleton(): Promise<Result<SecuritySettings | null, SecuritySettingsStoreError>> {
    if (this.readFailure !== undefined) return err(this.readFailure);
    const read = this.row;
    this.afterRead();
    return ok(read);
  }

  /**
   * @method readAllowlist
   * @description Reads the list of the row, or answers the failure a case set.
   * @returns The state of the list, `null` when none was saved, or the failure
   */
  async readAllowlist(): Promise<Result<AllowlistState | null, SecuritySettingsStoreError>> {
    return this.readFailure !== undefined ? err(this.readFailure) : ok(this.row);
  }

  /**
   * @method createDefault
   * @description Saves the default row, or answers the failure a case set.
   * @param id - The id of the row
   * @returns The saved row, or the failure
   */
  async createDefault(id: string): Promise<Result<SecuritySettings, SecuritySettingsStoreError>> {
    if (this.writeFailure !== undefined) return err(this.writeFailure);
    this.row = makeSecuritySettings({ id });
    return ok(this.row);
  }

  /**
   * @method updateWhileAllowlistIs
   * @description Changes the row while its list is still the one that was read.
   * @param id - The id of the row
   * @param read - The state of the list the change was decided on
   * @param fields - The fields to change
   * @returns The changed row, `null` when the list is another by now, or the failure a case set
   */
  async updateWhileAllowlistIs(
    id: string,
    read: AllowlistState,
    fields: Partial<Omit<SecuritySettings, "id" | "updatedAt">>
  ): Promise<Result<SecuritySettings | null, SecuritySettingsStoreError>> {
    if (this.writeFailure !== undefined) return err(this.writeFailure);
    const row = this.row;
    if (
      row === null ||
      row.id !== id ||
      row.ipAllowlistEnabled !== read.ipAllowlistEnabled ||
      row.ipAllowlist.join() !== read.ipAllowlist.join()
    ) {
      return ok(null);
    }
    this.row = { ...row, ...fields };
    return ok(this.row);
  }
}

/** An audit log that keeps its records, or raises what a case sets. */
export class InMemoryAuditLog {
  readonly records: AuditLogCreateInput[] = [];
  failure: Error | undefined;

  /**
   * @method create
   * @description Keeps the record, or raises what a case set.
   * @param record - The record to keep
   */
  async create(record: AuditLogCreateInput): Promise<void> {
    if (this.failure !== undefined) throw this.failure;
    this.records.push(record);
  }
}

/**
 * @description Builds a Unit of Work over the settings' store: an `err` puts back the row the
 *   work found, as a rollback does.
 * @param settings - The store the work writes to
 * @param commitFailure - What the transaction raises once the work has ended, when given
 * @returns The Unit of Work
 */
export function makeUnitOfWork(
  settings: InMemorySecuritySettings,
  commitFailure?: Error
): UnitOfWork {
  return {
    executeInTransaction: (work) => work(),
    executeResultInTransaction: async (work) => {
      const found = settings.row;
      const outcome = await work();
      if (!outcome.ok) settings.row = found;
      if (commitFailure !== undefined) throw commitFailure;
      return outcome;
    },
  };
}
