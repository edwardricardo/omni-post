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
        action: AuditActions.SYSTEM_CONFIG_CHANGED,
        resource: "System",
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
        AuditActions.SYSTEM_CONFIG_CHANGED,
        "Action should match"
      );
      assert.strictEqual(logResult.value.resource, "System", "Resource should match");

      testAuditLogIds.push(logResult.value.id);
    });
  });

  describe("Audit Filtering", () => {
    before(async () => {
      // Create several test logs with different actions
      const testLogs = [
        { action: AuditActions.LOGIN, success: true },
        { action: AuditActions.LOGIN_FAILED, success: false },
        { action: AuditActions.USER_CREATED, success: true },
        { action: AuditActions.LOGOUT, success: true },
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
          action: success ? AuditActions.LOGIN : AuditActions.LOGIN_FAILED,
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
      const createResult = await auditService.log({
        action: AuditActions.POST_CREATED,
        resource: "Post",
        resourceId: testResourceId,
        details: {
          title: "Test Post",
          projectId: "test-project",
        },
        success: true,
      });

      assert.ok(createResult.ok, "Should create resource audit log");
      if (!createResult.ok) return;
      testAuditLogIds.push(createResult.value.id);

      const updateResult = await auditService.log({
        action: AuditActions.POST_UPDATED,
        resource: "Post",
        resourceId: testResourceId,
        details: {
          changes: ["title", "body"],
        },
        success: true,
      });

      assert.ok(updateResult.ok, "Should create update audit log");
      if (!updateResult.ok) return;
      testAuditLogIds.push(updateResult.value.id);

      // Get logs for the specific resource
      const resourceLogsResult = await auditService.getLogs({
        resource: "Post",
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
        assert.strictEqual(log.resource, "Post", "Should be POST resource");
        assert.strictEqual(log.resourceId, testResourceId, "Should have correct resource ID");
      });
    });
  });
});
