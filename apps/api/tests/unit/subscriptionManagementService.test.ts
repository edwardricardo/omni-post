/**
 * @file subscriptionManagementService.test.ts
 * @description Unit tests for SubscriptionManagementService with its repository
 *              ports mocked: subscription-limit validation (project / team / media).
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@infra/prisma", () => ({ prisma: { auditLog: { create: vi.fn() } }, Prisma: {} }));

const { SubscriptionManagementService } =
  await import("@core/billing/SubscriptionManagementService.js");

function makeDeps() {
  return {
    subscriptionQueryRepo: {
      list: vi.fn().mockResolvedValue({ subscriptions: [], total: 0 }),
      getMaxProjects: vi.fn().mockResolvedValue(5),
    },
    projectQueryRepo: {
      countByAccountId: vi.fn().mockResolvedValue(2),
      getMediaCountsByAccount: vi.fn().mockResolvedValue([{ type: "image", count: 10 }]),
    },
  };
}

function makeService(deps: ReturnType<typeof makeDeps>) {
  return new SubscriptionManagementService(
    deps.subscriptionQueryRepo as never,
    deps.projectQueryRepo as never
  );
}

describe("SubscriptionManagementService", () => {
  let deps: ReturnType<typeof makeDeps>;
  let service: InstanceType<typeof SubscriptionManagementService>;

  beforeEach(() => {
    deps = makeDeps();
    service = makeService(deps);
  });

  it("validateSubscriptionLimits CREATE_PROJECT allows within the limit", async () => {
    deps.subscriptionQueryRepo.getMaxProjects.mockResolvedValue(5);
    deps.projectQueryRepo.countByAccountId.mockResolvedValue(2);
    const result = await service.validateSubscriptionLimits("acc-1", "CREATE_PROJECT");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.allowed).toBe(true);
      expect(result.value.limit).toBe(5);
      expect(result.value.remaining).toBe(3);
    }
  });

  it("validateSubscriptionLimits returns NOT_FOUND when no subscription exists", async () => {
    deps.subscriptionQueryRepo.getMaxProjects.mockResolvedValue(null);
    const result = await service.validateSubscriptionLimits("acc-x", "CREATE_PROJECT");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("NOT_FOUND");
  });

  it("validateSubscriptionLimits UPLOAD_MEDIA estimates storage from media counts", async () => {
    deps.subscriptionQueryRepo.getMaxProjects.mockResolvedValue(5);
    deps.projectQueryRepo.getMediaCountsByAccount.mockResolvedValue([
      { type: "video", count: 100 },
    ]);
    const result = await service.validateSubscriptionLimits("acc-1", "UPLOAD_MEDIA");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(deps.projectQueryRepo.getMediaCountsByAccount).toHaveBeenCalledWith("acc-1");
      expect(result.value.limit).toBe(50); // maxProjects(5) * 10
    }
  });
});
