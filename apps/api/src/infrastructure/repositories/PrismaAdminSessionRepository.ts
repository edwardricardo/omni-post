/**
 * @file PrismaAdminSessionRepository.ts
 * @description Prisma adapter implementing AdminSessionRepository.
 *              Receives PrismaClient via constructor injection; every write resolves
 *              the active UoW transaction client per call.
 * @layer infrastructure
 */

import type { PrismaClient, Prisma } from "@infra/prisma";
import { PrismaUnitOfWork } from "@adapters/db-prisma";
import type {
  AdminSessionRepository,
  AdminSessionRevokeReason,
} from "@core/domain/repositories/AdminSessionRepository.js";

/**
 * Prisma implementation of AdminSessionRepository.
 *
 * Register as a singleton in the DI container via TOKENS.AdminSessionRepository.
 */
export class PrismaAdminSessionRepository implements AdminSessionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /** Resolve the active UoW transaction client, or the base client. */
  private getClient(): PrismaClient | Prisma.TransactionClient {
    return PrismaUnitOfWork.getTransactionClient() ?? this.prisma;
  }

  /**
   * @method revokeAllForUser
   * @description Revoke every active session belonging to a user, storing the reason in the
   *   `revokeReason` column the other revocations write theirs to.
   * @param userId - Owning AdminUser id
   * @param reason - Why the sessions end, one reason of `ADMIN_SESSION_REVOKE_REASONS`, stored on
   *   each as its `revokeReason`
   * @returns Count of sessions revoked
   */
  async revokeAllForUser(userId: string, reason: AdminSessionRevokeReason): Promise<number> {
    const result = await this.getClient().adminSession.updateMany({
      where: { userId, isActive: true },
      data: { isActive: false, revokedAt: new Date(), revokeReason: reason },
    });
    return result.count;
  }
}
