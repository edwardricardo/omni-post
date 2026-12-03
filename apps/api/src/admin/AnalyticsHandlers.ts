/**
 * @file AnalyticsHandlers.ts
 * @description Facade that re-exports the AnalyticsRouteHandler class composed
 *              from dashboard, compliance, and account sub-handlers.
 * @layer infrastructure
 */
import { FastifyRequest, FastifyReply } from "fastify";
import { BaseRouteHandler } from "../lib/route-handler/index.js";
import type { PrismaClient } from "@infra/prisma";
import type { ComplianceService } from "@core/compliance/ComplianceService.js";
import { AnalyticsDashboardHandler } from "./AnalyticsDashboardHandlers.js";
import { AnalyticsComplianceHandler } from "./AnalyticsComplianceHandlers.js";
import { AnalyticsAccountHandler } from "./AnalyticsAccountHandlers.js";

/**
 * Analytics Route Handler
 * Composes dashboard, compliance, and account sub-handlers into a single API
 */
export class AnalyticsRouteHandler extends BaseRouteHandler {
  protected routeName = "analytics";

  private readonly dashboardHandler: AnalyticsDashboardHandler;
  private readonly complianceHandler: AnalyticsComplianceHandler;
  private readonly accountHandler: AnalyticsAccountHandler;

  constructor(prisma: PrismaClient, complianceService?: ComplianceService) {
    super();
    this.dashboardHandler = new AnalyticsDashboardHandler(prisma, complianceService);
    this.complianceHandler = new AnalyticsComplianceHandler(prisma);
    this.accountHandler = new AnalyticsAccountHandler(prisma);
  }

  /**
   * @method getAnalyticsMetrics
   * @description GET /admin/analytics/metrics. Delegates to the dashboard sub-handler, which
   *   answers the analytics dashboard's KPIs.
   * @param request - The request, whose query carries the optional date range and provider
   * @param reply - The reply the KPIs are sent on
   */
  async getAnalyticsMetrics(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    return this.dashboardHandler.getAnalyticsMetrics(request, reply);
  }

  /**
   * @method getComplianceMetrics
   * @description GET /admin/compliance/metrics. Delegates to the dashboard sub-handler, which
   *   answers the compliance status overview.
   * @param request - The authenticated request; it carries no parameters
   * @param reply - The reply the overview is sent on
   */
  async getComplianceMetrics(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    return this.dashboardHandler.getComplianceMetrics(request, reply);
  }

  /**
   * @method getComplianceAuditLogs
   * @description GET /admin/compliance/audit-logs. Delegates to the compliance sub-handler, which
   *   answers one filtered page of audit log rows.
   * @param request - The request, whose query carries the page, the filters and the sort
   * @param reply - The reply the page is sent on
   */
  async getComplianceAuditLogs(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    return this.complianceHandler.getComplianceAuditLogs(request, reply);
  }

  /**
   * @method updateAccount
   * @description Delegates an account settings update to the account sub-handler.
   * @param request - The request, whose params name the account and whose body carries the
   *   settings
   * @param reply - The reply the outcome is sent on
   */
  async updateAccount(request: FastifyRequest, reply: FastifyReply): Promise<void> {
    return this.accountHandler.updateAccount(request, reply);
  }
}
