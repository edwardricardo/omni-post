/**
 * @file turnOffIpAllowlistProcess.ts
 * @description What the command that turns the IP allowlist off loads once its arguments are
 *              right: the API's typed env module, which validates the environment and refuses to go
 *              on when it is not the API's, and its use case over the Prisma singleton. It does not
 *              build the API's container: the command needs the database alone.
 *
 *              The client is the singleton without the tenant guard. `SecuritySettings` and
 *              `AuditLog`, the tables the command writes, are not tenant-scoped, and the command
 *              binds no tenant and no system context.
 * @layer infrastructure
 */

import "../../config/env.js";
import { PrismaUnitOfWork } from "@adapters/db-prisma";
import { TurnOffIpAllowlistUseCase } from "@core/compliance/TurnOffIpAllowlistUseCase.js";
import { prisma, verifyDatabaseAuth } from "@infra/prisma";
import type { TurnOffIpAllowlistCommand } from "../../cli/turnOffIpAllowlistCommand.js";
import { ambientTenantContextProvider } from "../../security/tenantContext.js";
import { PrismaAuditLogRepository } from "../repositories/PrismaAuditLogRepository.js";
import { PrismaSecuritySettingsRepository } from "../repositories/PrismaSecuritySettingsRepository.js";

/**
 * @function openTurnOffIpAllowlistCommand
 * @description Builds the command on the Prisma singleton; building it opens no connection. The
 *   singleton is released with `$disconnect` and not through `closeDatabaseConnections`, which
 *   writes a line to standard output.
 * @returns The use case, the check of the database connection and its release
 */
export function openTurnOffIpAllowlistCommand(): TurnOffIpAllowlistCommand {
  return {
    turnOffIpAllowlist: new TurnOffIpAllowlistUseCase(
      new PrismaSecuritySettingsRepository(prisma),
      new PrismaAuditLogRepository(prisma),
      new PrismaUnitOfWork(prisma, ambientTenantContextProvider)
    ),
    connect: verifyDatabaseAuth,
    close: () => prisma.$disconnect(),
  };
}
