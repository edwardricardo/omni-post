/**
 * @file AnalyticsComplianceHandlers.ts
 * @description Handles the compliance audit log endpoint of the admin panel.
 * @layer infrastructure
 */
import { FastifyRequest, FastifyReply } from "fastify";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import type { PrismaClient, Prisma } from "@infra/prisma";
import { ComplianceAuditLogsQuerySchema } from "./analyticsSchemas.js";

/**
 * Analytics Compliance Route Handler
 * Provides the compliance audit log query
 */
export class AnalyticsComplianceHandler extends BaseRouteHandler {
  protected routeName = "analytics-compliance";

  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  /**
   * @method getComplianceAuditLogs
   * @description GET /admin/compliance/audit-logs. Answers one page of audit log rows, each with
   *   the administrator who acted, filtered by action, resource, user, outcome and date range,
   *   and sorted by the requested field.
   * @param request - The request, whose query carries the page, the filters and the sort
   * @param reply - The reply the page is sent on
   */
  async getComplianceAuditLogs(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    this.logInfo(ctx, "Fetching compliance audit logs");

    const validated = await this.validateQuery(ctx, ComplianceAuditLogsQuerySchema);
    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const {
      page,
      limit,
      action,
      resource,
      userId,
      success,
      startDate,
      endDate,
      sortBy,
      sortOrder,
    } = validated.value;

    try {
      const pageNum = page ?? 1;
      const limitNum = limit ?? 20;
      const sortField = sortBy ?? "createdAt";
      const sortDir = sortOrder ?? "desc";

      // Build where clause with conditional filtering
      const whereClause: Prisma.AuditLogWhereInput = {};

      if (action) {
        whereClause.action = action;
      }

      if (resource) {
        whereClause.resource = resource;
      }

      if (userId) {
        whereClause.userId = userId;
      }

      if (success !== undefined) {
        whereClause.success = success;
      }

      if (startDate || endDate) {
        whereClause.createdAt = {};
        if (startDate) {
          whereClause.createdAt.gte = new Date(startDate);
        }
        if (endDate) {
          whereClause.createdAt.lte = new Date(endDate);
        }
      }

      const total = await this.prisma.auditLog.count({ where: whereClause });
      const offset = (pageNum - 1) * limitNum;

      const orderByClause: Record<string, "asc" | "desc"> = {};
      orderByClause[sortField] = sortDir;

      const logs = await this.prisma.auditLog.findMany({
        where: whereClause,
        include: {
          user: {
            select: {
              id: true,
              name: true,
              email: true,
              role: { select: { name: true } },
            },
          },
        },
        orderBy: orderByClause,
        skip: offset,
        take: limitNum,
      });

      const formattedLogs = logs.map((log) => ({
        id: log.id,
        userId: log.userId,
        user: log.user
          ? {
              id: log.user.id,
              name: log.user.name,
              email: log.user.email,
              role: log.user.role.name,
            }
          : null,
        action: log.action,
        resource: log.resource,
        resourceId: log.resourceId,
        details: log.details,
        ipAddress: log.ipAddress,
        userAgent: log.userAgent,
        success: log.success,
        error: log.error,
        createdAt: log.createdAt,
      }));

      this.logInfo(ctx, "Compliance audit logs fetched successfully", {
        total,
        page: pageNum,
        limit: limitNum,
        returned: formattedLogs.length,
      });

      return this.sendSuccess(
        ctx,
        this.formatPaginatedResponse(formattedLogs, total, pageNum, limitNum)
      );
    } catch (error) {
      this.logError(ctx, "Failed to fetch compliance audit logs", { error });
      return this.sendError(ctx, 500, "Failed to fetch compliance audit logs");
    }
  }
}
