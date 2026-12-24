/**
 * @file accountLifecycleQueryService.ts
 * @description Lists the administrators' accounts with filters and pagination.
 * @layer infrastructure
 */

import { ok, err, type Result } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import { logger } from "../lib/logger.js";

const adminLogger = logger.child({ module: "admin" });
import type { AdminRoleKind } from "@core/domain/repositories/ReadModelDtos.js";
import { BaseService } from "../services/BaseService.js";
import type { AccountProfile, AccountFilters } from "./accountLifecycleTypes.js";

// ---------------------------------------------------------------------------
// Internal helper — maps a Prisma AdminUser row to the public AccountProfile
// shape.
// ---------------------------------------------------------------------------

/**
 * @function mapAdminUserToProfile
 * @description Maps a Prisma AdminUser row to the public AccountProfile DTO, joining the
 *              required derived fields.
 * @param prisma - Prisma client (for the derived fields)
 * @param user - Raw AdminUser row
 * @returns AccountProfile DTO
 */
async function mapAdminUserToProfile(
  prisma: PrismaClient,
  user: {
    id: string;
    email: string;
    name: string;
    role: AdminRoleKind;
    isActive: boolean;
    emailVerified: boolean;
    lastLoginAt: Date | null;
    mfaEnabled: boolean;
    createdAt: Date;
    updatedAt: Date;
    sessions?: Array<{ createdAt: Date }>;
  }
): Promise<AccountProfile> {
  const sessionCount = user.sessions
    ? user.sessions.length
    : await prisma.adminSession.count({
        where: { userId: user.id, isActive: true },
      });

  const lastActivity = user.sessions?.[0]?.createdAt ?? user.lastLoginAt ?? null;

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isActive: user.isActive,
    emailVerified: user.emailVerified,
    lastLoginAt: user.lastLoginAt,
    mfaEnabled: user.mfaEnabled,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    sessionCount,
    lastActivity,
  };
}

// ---------------------------------------------------------------------------

export class AccountLifecycleQueryService extends BaseService {
  constructor(private readonly prisma: PrismaClient) {
    super("AccountLifecycleQueryService");
  }

  /**
   * @method listAccounts
   * @description Lists the administrators a page at a time, newest first.
   * @param filters - What the administrators listed must match; none lists them all
   * @param page - The page, from 1
   * @param limit - How many administrators a page holds
   * @returns The page and the total that matches, or `DATABASE_ERROR`
   */
  async listAccounts(
    filters: AccountFilters = {},
    page = 1,
    limit = 50
  ): Promise<
    Result<
      { accounts: AccountProfile[]; total: number; page: number; limit: number },
      "DATABASE_ERROR"
    >
  > {
    try {
      const offset = (page - 1) * limit;

      // Build where clause
      const where: Record<string, unknown> = {};

      if (filters.role) {
        where.role = { name: filters.role };
      }

      if (filters.isActive !== undefined) {
        where.isActive = filters.isActive;
      }

      if (filters.emailVerified !== undefined) {
        where.emailVerified = filters.emailVerified;
      }

      if (filters.mfaEnabled !== undefined) {
        where.mfaEnabled = filters.mfaEnabled;
      }

      if (filters.lastLoginAfter || filters.lastLoginBefore) {
        where.lastLoginAt = {};
        if (filters.lastLoginAfter) {
          (where.lastLoginAt as Record<string, Date>).gte = filters.lastLoginAfter;
        }
        if (filters.lastLoginBefore) {
          (where.lastLoginAt as Record<string, Date>).lte = filters.lastLoginBefore;
        }
      }

      if (filters.createdAfter || filters.createdBefore) {
        where.createdAt = {};
        if (filters.createdAfter) {
          (where.createdAt as Record<string, Date>).gte = filters.createdAfter;
        }
        if (filters.createdBefore) {
          (where.createdAt as Record<string, Date>).lte = filters.createdBefore;
        }
      }

      if (filters.search) {
        where.OR = [
          { email: { contains: filters.search, mode: "insensitive" } },
          { name: { contains: filters.search, mode: "insensitive" } },
        ];
      }

      // Get total count
      const total = await this.prisma.adminUser.count({ where });

      // Get users
      const users = await this.prisma.adminUser.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip: offset,
        take: limit,
        include: {
          role: true,
          sessions: {
            where: { isActive: true },
            orderBy: { createdAt: "desc" },
            take: 1,
          },
        },
      });

      const accounts = await Promise.all(
        users.map((user) => mapAdminUserToProfile(this.prisma, { ...user, role: user.role.name }))
      );

      return ok({
        accounts,
        total,
        page,
        limit,
      });
    } catch (error: unknown) {
      adminLogger.error({ err: error }, "List accounts error");
      return err("DATABASE_ERROR");
    }
  }
}
