/**
 * @file AnalyticsRepository.timeseries.integration.test.ts
 * @description Tests for AnalyticsRepository - the edge cases of its post and latest-entry reads
 * @layer infrastructure
 */
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaAnalyticsReadRepository } from "../../../src/infrastructure/repositories/PrismaAnalyticsReadRepository.js";
import { createSeedPrismaClient } from "../helpers/seedPrismaClient.js";

/**
 * Fixture AND subject channel: the suite proves the adapter's reads, not row security.
 */
const prisma = createSeedPrismaClient();
import {
  setupTestData,
  teardownTestData,
  testPostIds,
} from "./AnalyticsRepository.test-helpers.js";

describe("AnalyticsRepository - Edge Cases", () => {
  before(async () => {
    await setupTestData();
  });

  after(async () => {
    await teardownTestData();
  });

  it("handles concurrent queries correctly", async () => {
    const repo = new PrismaAnalyticsReadRepository(prisma);

    const results = await Promise.all([
      repo.getByPostIds([testPostIds[0]!]),
      repo.getLatestForPosts(testPostIds),
    ]);

    assert.ok(results[0]!.length > 0);
    assert.ok(results[1]!.length > 0);
  });

  it("handles empty result sets gracefully", async () => {
    const repo = new PrismaAnalyticsReadRepository(prisma);

    const analytics = await repo.getByPostIds(["non-existent-post"]);
    assert.equal(analytics.length, 0);

    const latest = await repo.getLatestForPosts(["non-existent-post"]);
    assert.equal(latest.length, 0);
  });
});
