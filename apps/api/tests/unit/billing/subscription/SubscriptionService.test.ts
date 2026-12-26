/**
 * @file SubscriptionService.test.ts
 * @description Unit tests for the SubscriptionService facade. Verifies it delegates
 *              each operation to the injected collaborator service with the right
 *              arguments (including the auto-renewal actor and the trial stats).
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { SubscriptionService } from "@core/billing/SubscriptionService.js";

function makeDeps() {
  return {
    plans: { getAllPlansFromDB: vi.fn().mockResolvedValue([]) },
    management: {
      listProviderSubscriptions: vi.fn().mockResolvedValue({ subscriptions: [], total: 0 }),
      validateSubscriptionLimits: vi.fn(),
    },
    trials: {
      startTrial: vi.fn(),
      endTrial: vi.fn(),
      processAutoRenewals: vi
        .fn()
        .mockResolvedValue({ ok: true, value: { processed: 0, failed: 0, details: [] } }),
      getExpiringTrials: vi.fn(),
      convertTrialToPaid: vi.fn(),
      getTrialStats: vi.fn().mockResolvedValue({ totalTrials: 1 }),
    },
    stats: { getSubscriptionStats: vi.fn() },
  };
}

describe("SubscriptionService facade", () => {
  let deps: ReturnType<typeof makeDeps>;
  let service: SubscriptionService;

  beforeEach(() => {
    deps = makeDeps();
    service = new SubscriptionService(
      deps.plans as never,
      deps.management as never,
      deps.trials as never,
      deps.stats as never
    );
  });

  it("forwards the auto-renewal actor to the trial service", async () => {
    await service.processAutoRenewals("admin-9");
    expect(deps.trials.processAutoRenewals).toHaveBeenCalledWith("admin-9");
  });

  it("delegates getTrialStats to the trial service", async () => {
    const stats = await service.getTrialStats();
    expect(deps.trials.getTrialStats).toHaveBeenCalled();
    expect(stats.totalTrials).toBe(1);
  });
});
