/**
 * @file auditRoutes.ts
 * @description REST API endpoints for querying and exporting audit logs with
 *              filtering, pagination, and CSV export capabilities.
 * @layer infrastructure
 */
import { FastifyPluginAsync, FastifyRequest, FastifyReply } from "fastify";
import { z } from "zod";
import {
  IdSchema,
  exportToCSV,
  generateCSVFilename,
  type ColumnDefinition,
} from "@packages/api-common";
import { BaseRouteHandler, type RouteContext } from "../lib/route-handler/index.js";
import type { AuditService } from "./auditService.js";
import { requireAdminAuth } from "../admin/auth/adminAuthMiddleware.js";
import { requirePermission } from "../auth/rbacMiddleware.js";
import { Permission } from "@core/domain/auth/Permission.js";
import { TOKENS } from "../infrastructure/container/types.js";

// Zod schemas for validation
const AuditLogsQuerySchema = z.object({
  query: z.object({
    // eslint-disable-next-line no-restricted-syntax -- a filter of an administrator's read, not who acts
    userId: IdSchema.optional(),
    action: z.string().optional(),
    resource: z.string().optional(),
    resourceId: z.string().optional(),
    success: z.boolean().optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    limit: z.coerce.number().min(1).max(1000).default(50),
    offset: z.coerce.number().min(0).default(0),
  }),
});

const AuditStatsQuerySchema = z.object({
  query: z.object({
    // eslint-disable-next-line no-restricted-syntax -- a filter of an administrator's read, not who acts
    userId: IdSchema.optional(),
    action: z.string().optional(),
    resource: z.string().optional(),
    resourceId: z.string().optional(),
    success: z.boolean().optional(),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
  }),
});

const ExportAuditLogsSchema = z.object({
  query: z.object({
    format: z.enum(["json", "csv"]).default("json"),
    startDate: z.string().datetime().optional(),
    endDate: z.string().datetime().optional(),
    // eslint-disable-next-line no-restricted-syntax -- a filter of an administrator's read, not who acts
    userId: IdSchema.optional(),
    resource: z.string().optional(),
  }),
});

// BaseRouteHandler implementation
class AuditRouteHandler extends BaseRouteHandler {
  protected routeName = "audit";

  constructor(private readonly auditService: AuditService) {
    super();
  }

  async getAuditLogs(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<z.infer<typeof AuditLogsQuerySchema>>(ctx, {
      query: AuditLogsQuerySchema.shape.query,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const query = validated.value.query;
    const startDate = query.startDate ? new Date(query.startDate) : undefined;
    const endDate = query.endDate ? new Date(query.endDate) : undefined;

    const filters = {
      ...(query.userId && { userId: query.userId }),
      ...(query.action && { action: query.action }),
      ...(query.resource && { resource: query.resource }),
      ...(query.resourceId && { resourceId: query.resourceId }),
      ...(query.success !== undefined && { success: query.success }),
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
      limit: query.limit,
      offset: query.offset,
    };

    const result = await this.auditService.getLogs(filters);

    if (!result.ok) {
      return this.sendError(ctx, 500, "Failed to retrieve audit logs");
    }

    this.logInfo(ctx, "Audit logs retrieved", { count: result.value.length, filters });
    return this.sendSuccess(ctx, { logs: result.value, filters });
  }

  async getAuditStats(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<z.infer<typeof AuditStatsQuerySchema>>(ctx, {
      query: AuditStatsQuerySchema.shape.query,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const query = validated.value.query;
    const startDate = query.startDate ? new Date(query.startDate) : undefined;
    const endDate = query.endDate ? new Date(query.endDate) : undefined;

    const filters = {
      ...(query.userId && { userId: query.userId }),
      ...(query.action && { action: query.action }),
      ...(query.resource && { resource: query.resource }),
      ...(query.resourceId && { resourceId: query.resourceId }),
      ...(query.success !== undefined && { success: query.success }),
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
    };

    const result = await this.auditService.getStats(filters);

    if (!result.ok) {
      return this.sendError(ctx, 500, "Failed to retrieve audit statistics");
    }

    return this.sendSuccess(ctx, { stats: result.value, filters });
  }

  async exportAuditLogs(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const ctx: RouteContext = { request, reply };

    const validated = await this.validateRequest<z.infer<typeof ExportAuditLogsSchema>>(ctx, {
      query: ExportAuditLogsSchema.shape.query,
    });

    if (!validated.ok) {
      return this.sendError(ctx, 400, "Invalid query parameters");
    }

    const query = validated.value.query;
    const startDate = query.startDate ? new Date(query.startDate) : undefined;
    const endDate = query.endDate ? new Date(query.endDate) : undefined;

    const filters = {
      ...(query.userId && { userId: query.userId }),
      ...(query.resource && { resource: query.resource }),
      ...(startDate && { startDate }),
      ...(endDate && { endDate }),
      limit: 10000, // Large limit for export
    };

    const result = await this.auditService.getLogs(filters);

    if (!result.ok) {
      return this.sendError(ctx, 500, "Failed to export audit logs");
    }

    const logs = result.value;
    const format = query.format;

    if (format === "csv") {
      // Use RFC 4180 compliant CSV export utility
      const columns: ColumnDefinition<(typeof logs)[0]>[] = [
        {
          key: "createdAt",
          header: "Timestamp",
          format: (date) => (date instanceof Date ? date.toISOString() : String(date)),
        },
        { key: "user.email", header: "User Email" },
        { key: "action", header: "Action" },
        { key: "resource", header: "Resource" },
        { key: "resourceId", header: "Resource ID" },
        { key: "success", header: "Success", format: (val) => String(val) },
        { key: "ipAddress", header: "IP Address" },
        { key: "userAgent", header: "User Agent" },
        { key: "error", header: "Error" },
      ];

      const csv = exportToCSV(logs, columns, {
        preventInjection: true,
        lineEnding: "CRLF",
      });

      const filename = generateCSVFilename("audit-logs");

      reply.header("Content-Type", "text/csv; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="${filename}"`);

      this.logInfo(ctx, "Audit logs exported as CSV", {
        count: logs.length,
        filters,
      });
      return reply.send(csv);
    } else {
      // JSON format
      const filename = `audit-logs-${new Date().toISOString().split("T")[0]}.json`;

      reply.header("Content-Type", "application/json");
      reply.header("Content-Disposition", `attachment; filename="${filename}"`);

      this.logInfo(ctx, "Audit logs exported as JSON", {
        count: logs.length,
        filters,
      });
      return reply.send({
        export_date: new Date().toISOString(),
        filters,
        total_records: logs.length,
        logs,
      });
    }
  }
}

// Fastify v5.6.1 Plugin Implementation
const auditRoutes: FastifyPluginAsync = async (fastify) => {
  const auditService = fastify.container!.resolve<AuditService>(TOKENS.AuditService);
  const handler = new AuditRouteHandler(auditService);

  // Get audit logs with filtering
  fastify.get(
    "/admin/audit/logs",
    { preHandler: [requireAdminAuth, requirePermission(Permission.AUDIT_READ)] },
    async (request, reply) => handler.getAuditLogs(request, reply)
  );

  // Get audit log statistics
  fastify.get(
    "/admin/audit/stats",
    { preHandler: [requireAdminAuth, requirePermission(Permission.AUDIT_READ)] },
    async (request, reply) => handler.getAuditStats(request, reply)
  );

  // Export audit logs (for compliance)
  fastify.get(
    "/admin/audit/export",
    { preHandler: [requireAdminAuth, requirePermission(Permission.AUDIT_EXPORT)] },
    async (request, reply) => handler.exportAuditLogs(request, reply)
  );
};

export { auditRoutes };
