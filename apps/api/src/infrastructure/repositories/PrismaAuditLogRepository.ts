/**
 * @file PrismaAuditLogRepository.ts
 * @description Prisma adapter implementing AuditLogRepository. Receives PrismaClient via constructor injection and resolves the active Unit-of-Work transaction client per call.
 * @layer infrastructure
 */

import type { PrismaClient, Prisma } from "@infra/prisma";
import { PrismaUnitOfWork } from "@adapters/db-prisma";
import type {
  AuditLogRepository,
  AuditLogCreateInput,
} from "@core/domain/repositories/AuditLogRepository.js";

/**
 * Prisma implementation of AuditLogRepository.
 *
 * Register as a singleton in the DI container via TOKENS.AuditLogRepository.
 */
export class PrismaAuditLogRepository implements AuditLogRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Resolve the active transaction client when an audit write happens inside a
   * Unit-of-Work transaction, falling back to the base client otherwise.
   */
  private getClient(): PrismaClient | Prisma.TransactionClient {
    return PrismaUnitOfWork.getTransactionClient() ?? this.prisma;
  }

  /**
   * @method create
   * @description Persist a single audit-trail entry, including only the columns that carry
   *   a value.
   * @param input - The audit entry
   */
  async create(input: AuditLogCreateInput): Promise<void> {
    await this.getClient().auditLog.create({
      data: {
        action: input.action,
        actorType: input.actorType,
        details: input.details as Prisma.InputJsonValue,
        success: input.success,
        ...(input.resource !== undefined && { resource: input.resource }),
        ...(input.resourceId !== undefined && { resourceId: input.resourceId }),
        ...(input.userId !== undefined && { userId: input.userId }),
        ...(input.customerUserId !== undefined && { customerUserId: input.customerUserId }),
        ...(input.accountId !== undefined && { accountId: input.accountId }),
        ...(input.ipAddress !== undefined && { ipAddress: input.ipAddress }),
        ...(input.userAgent !== undefined && { userAgent: input.userAgent }),
        ...(input.error !== undefined && { error: input.error }),
      },
    });
  }

  /**
   * @method anonymizeUser
   * @description Detach a user from their audit entries by nulling the userId, preserving
   *   the entries for compliance after the user is deleted.
   * @param userId - The user's id
   * @returns How many entries changed
   */
  async anonymizeUser(userId: string): Promise<number> {
    const result = await this.getClient().auditLog.updateMany({
      where: { userId },
      data: { userId: null },
    });
    return result.count;
  }
}
