/**
 * @file audit.integration.test.ts
 * @description Tests for Audit System
 * @layer infrastructure
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { AuditService, AuditActions, AuditResources } from "../src/audit/auditService.js";
import { createSeedPrismaClient } from "./integration/helpers/seedPrismaClient.js";

/**
 * Fixture channel. The subject is the audit API over HTTP; this client plants the actors and
 * reads back the AuditLog rows the API wrote.
 */
const prisma = createSeedPrismaClient();

const auditService = new AuditService(prisma);

describe("Audit System", () => {
  const testAuditLogIds: string[] = [];

  after(async () => {
    // Cleanup test data
    try {
      // Clean up test audit logs
      if (testAuditLogIds.length > 0) {
        await prisma.auditLog.deleteMany({
          where: {
            id: {
              in: testAuditLogIds,
            },
          },
        });
      }

      // Clean up specific test logs
      await prisma.auditLog.deleteMany({
        where: {
          OR: [
            { action: { contains: "TEST" } },
            { details: { path: ["configKey"], equals: "test_setting" } },
            { resourceId: "test-resource-123" },
          ],
        },
      });
    } catch (error) {
      console.warn("Cleanup warning:", error);
    }
  });

  describe("Basic Audit Logging", () => {
    it("should create audit log entry", async () => {
      const logResult = await auditService.log({
        action: AuditActions.ACCOUNT_DELETED,
        resource: AuditResources.ACCOUNT,
        details: {
          configKey: "test_setting",
          oldValue: "old",
          newValue: "new",
        },
        ipAddress: "127.0.0.1",
        userAgent: "Test-Agent",
        success: true,
      });

      assert.ok(logResult.ok, `Failed to create audit log: ${logResult.ok ? "" : logResult.error}`);
      if (!logResult.ok) return;
      assert.ok(logResult.value.id, "Audit log should have an ID");
      assert.strictEqual(
        logResult.value.action,
        AuditActions.ACCOUNT_DELETED,
        "Action should match"
      );
      assert.strictEqual(logResult.value.resource, AuditResources.ACCOUNT, "Resource should match");

      testAuditLogIds.push(logResult.value.id);
    });
  });

  describe("Audit Filtering", () => {
    before(async () => {
      // Create several test logs with different actions
      const testLogs = [
        { action: "LOGIN_SUCCESS", success: true },
        { action: "LOGIN_FAILURE", success: false },
        { action: "USER_ROLE_UPDATED", success: true },
        { action: "ACCOUNT_UNLOCKED", success: true },
      ];

      for (const logData of testLogs) {
        const result = await auditService.log({
          action: logData.action,
          resource: AuditResources.USER,
          success: logData.success,
          ipAddress: "127.0.0.1",
        });

        if (result.ok) {
          testAuditLogIds.push(result.value.id);
        }
      }
    });

    it("should filter logs by success status", async () => {
      const successLogsResult = await auditService.getLogs({ success: true, limit: 100 });
      const failedLogsResult = await auditService.getLogs({ success: false, limit: 100 });

      assert.ok(successLogsResult.ok, "Should retrieve successful logs");
      assert.ok(failedLogsResult.ok, "Should retrieve failed logs");
      if (!successLogsResult.ok || !failedLogsResult.ok) return;

      assert.ok(successLogsResult.value.length > 0, "Should have successful logs");
      assert.ok(failedLogsResult.value.length > 0, "Should have failed logs");

      // Verify all results match the filter
      successLogsResult.value.forEach((log) => {
        assert.strictEqual(log.success, true, "All logs should be successful");
      });

      failedLogsResult.value.forEach((log) => {
        assert.strictEqual(log.success, false, "All logs should be failed");
      });
    });

    it("should filter logs by date range", async () => {
      const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
      const recentLogsResult = await auditService.getLogs({
        startDate: oneHourAgo,
        limit: 100,
      });

      assert.ok(
        recentLogsResult.ok,
        `Failed to filter by date: ${recentLogsResult.ok ? "" : recentLogsResult.error}`
      );
      if (!recentLogsResult.ok) return;
      assert.ok(recentLogsResult.value.length > 0, "Should have recent logs");

      // Verify all logs are within date range
      recentLogsResult.value.forEach((log) => {
        assert.ok(log.createdAt >= oneHourAgo, "All logs should be from last hour");
      });
    });
  });

  describe("Audit Statistics", () => {
    // The statistics are global, so this describe seeds one successful and one failed entry of
    // its own: on an empty database, and in any test order, there is something to count.
    before(async () => {
      for (const success of [true, false]) {
        const result = await auditService.log({
          action: success ? "LOGIN_SUCCESS" : "LOGIN_FAILURE",
          resource: AuditResources.USER,
          success,
          ipAddress: "127.0.0.1",
        });
        assert.ok(result.ok, `Failed to seed an audit log: ${result.ok ? "" : result.error}`);
        if (result.ok) {
          testAuditLogIds.push(result.value.id);
        }
      }
    });

    it("should retrieve audit statistics", async () => {
      const statsResult = await auditService.getStats();

      assert.ok(
        statsResult.ok,
        `Failed to get statistics: ${statsResult.ok ? "" : statsResult.error}`
      );
      if (!statsResult.ok) return;

      const stats = statsResult.value;
      assert.ok(stats.total >= 2, "Should count at least the two seeded logs");
      assert.ok(stats.successful >= 1, "Should count the seeded successful log");
      assert.ok(stats.failed >= 1, "Should count the seeded failed log");
      assert.ok(Array.isArray(stats.topActions), "Should have top actions array");
      assert.ok(Array.isArray(stats.topResources), "Should have top resources array");
      assert.ok(Array.isArray(stats.topUsers), "Should have top users array");
    });
  });

  describe("Resource-Specific Audit Logging", () => {
    it("should create and retrieve resource-specific audit logs", async () => {
      const testResourceId = "test-resource-123";

      // Create logs for a specific resource
      const refusedResult = await auditService.log({
        action: AuditActions.PROJECT_DELETED,
        resource: AuditResources.PROJECT,
        resourceId: testResourceId,
        details: { mode: "soft" },
        success: false,
        error: "Database unavailable",
      });

      assert.ok(refusedResult.ok, "Should create the audit log of the failed deletion");
      if (!refusedResult.ok) return;
      testAuditLogIds.push(refusedResult.value.id);

      const completedResult = await auditService.log({
        action: AuditActions.PROJECT_DELETED,
        resource: AuditResources.PROJECT,
        resourceId: testResourceId,
        details: { mode: "soft" },
        success: true,
      });

      assert.ok(completedResult.ok, "Should create the audit log of the completed deletion");
      if (!completedResult.ok) return;
      testAuditLogIds.push(completedResult.value.id);

      // Get logs for the specific resource
      const resourceLogsResult = await auditService.getLogs({
        resource: AuditResources.PROJECT,
        resourceId: testResourceId,
        limit: 10,
      });

      assert.ok(
        resourceLogsResult.ok,
        `Failed to get resource logs: ${resourceLogsResult.ok ? "" : resourceLogsResult.error}`
      );
      if (!resourceLogsResult.ok) return;
      assert.ok(
        resourceLogsResult.value.length >= 2,
        "Should have at least 2 resource-specific logs"
      );

      // Verify all logs are for the correct resource
      resourceLogsResult.value.forEach((log) => {
        assert.strictEqual(log.resource, AuditResources.PROJECT, "Should be the project resource");
        assert.strictEqual(log.resourceId, testResourceId, "Should have correct resource ID");
      });
    });
  });
});
