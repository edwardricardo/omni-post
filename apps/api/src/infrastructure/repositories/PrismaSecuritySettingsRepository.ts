/**
 * @file PrismaSecuritySettingsRepository.ts
 * @description Prisma adapter implementing `SecuritySettingsRepository`. It works on the client of
 *              the active Unit of Work when there is one. A store that fails is answered as
 *              DATABASE_ERROR, and what it raised goes to the log, the only place that names it.
 * @layer infrastructure
 */
import { ok, err, type Result } from "@shared/types";
import type { Prisma, PrismaClient } from "@infra/prisma";
import { PrismaUnitOfWork } from "@adapters/db-prisma";
import { createLogger } from "../../lib/logger.js";
import type {
  AllowlistState,
  SecuritySettings,
  SecuritySettingsRepository,
  SecuritySettingsStoreError,
} from "@core/domain/repositories/SecuritySettingsRepository.js";

const logger = createLogger("security-settings-repository");

/** Logs what the client raised and answers the port's one error. */
function storeFailed(
  raised: unknown,
  operation: string
): Result<never, SecuritySettingsStoreError> {
  logger.error(
    { err: raised, layer: "infrastructure", operation },
    "The security settings' store failed"
  );
  return err("DATABASE_ERROR");
}

/**
 * @class PrismaSecuritySettingsRepository
 * @description The one row of the security settings.
 */
export class PrismaSecuritySettingsRepository implements SecuritySettingsRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /** The transaction of the active Unit of Work, or the client itself outside one. */
  private get client(): PrismaClient | Prisma.TransactionClient {
    return PrismaUnitOfWork.getTransactionClient() ?? this.prisma;
  }

  /**
   * @method findSingleton
   * @description Reads the settings' one row.
   * @returns The row, null when no settings were ever saved, or DATABASE_ERROR
   */
  async findSingleton(): Promise<Result<SecuritySettings | null, SecuritySettingsStoreError>> {
    try {
      const row = await this.client.securitySettings.findFirst();
      return ok(row);
    } catch (error: unknown) {
      return storeFailed(error, "findSingleton");
    }
  }

  /**
   * @method readAllowlist
   * @description Reads the two columns of the IP allowlist and no other.
   * @returns The allowlist, null when no settings were ever saved, or DATABASE_ERROR
   */
  async readAllowlist(): Promise<Result<AllowlistState | null, SecuritySettingsStoreError>> {
    try {
      const allowlist = await this.client.securitySettings.findFirst({
        select: { ipAllowlistEnabled: true, ipAllowlist: true },
      });
      return ok(allowlist);
    } catch (error: unknown) {
      return storeFailed(error, "readAllowlist");
    }
  }

  /**
   * @method createDefault
   * @description Creates the row with every setting at the schema's default.
   * @param id - The row's id
   * @returns The created row, or DATABASE_ERROR
   */
  async createDefault(id: string): Promise<Result<SecuritySettings, SecuritySettingsStoreError>> {
    try {
      const row = await this.client.securitySettings.create({ data: { id } });
      return ok(row);
    } catch (error: unknown) {
      return storeFailed(error, "createDefault");
    }
  }

  /**
   * @method updateWhileUnchanged
   * @description Updates the row in one statement whose predicate names the version that was read,
   *   so the database decides whether it is still that one: under Read Committed a write committed
   *   meanwhile makes the statement read the row again, and it then matches nothing. The column
   *   keeps microseconds and the client reads milliseconds, so the version is the millisecond that
   *   was read; and the version written is always a later one, whatever the clock says.
   * @param id - The row's id
   * @param readVersion - The row's `updatedAt` as the caller read it
   * @param fields - The fields to write
   * @returns The updated row, null when the row was written since it was read, or DATABASE_ERROR
   */
  async updateWhileUnchanged(
    id: string,
    readVersion: Date,
    fields: Partial<Omit<SecuritySettings, "id" | "updatedAt">>
  ): Promise<Result<SecuritySettings | null, SecuritySettingsStoreError>> {
    const nextMillisecond = new Date(readVersion.getTime() + 1);
    try {
      const [row] = await this.client.securitySettings.updateManyAndReturn({
        where: { id, updatedAt: { gte: readVersion, lt: nextMillisecond } },
        data: {
          ...fields,
          updatedAt: new Date(Math.max(Date.now(), nextMillisecond.getTime())),
        },
      });
      return ok(row ?? null);
    } catch (error: unknown) {
      return storeFailed(error, "updateWhileUnchanged");
    }
  }
}
