/**
 * @file publishConsumers.unit.test.ts
 * @description The consumer checks of the workers process, run on the real health manager over
 *   queue doubles: one critical check for every queue the publish pipeline enqueues to, each asking
 *   its own queue, and the names the readiness verdict asks for.
 * @layer infrastructure
 */
import { describe, expect, it } from "vitest";
import { PUBLISH_PIPELINE_QUEUES } from "@adapters/queue-bullmq";
import { createHealthCheckManager } from "@monitoring/health-checks";
import { NoopBackgroundTaskScheduler } from "@observability/background-scheduler";
import { ok } from "@shared/types";
import {
  registerPublishConsumerChecks,
  type ConsumerQueues,
} from "../../src/health/publishConsumers.js";
import { evaluateReadiness } from "../../src/health/readiness.js";

/** Queues that report the consumers given for their name, and none for any other. */
function makeQueues(consumers: Readonly<Record<string, number>>): ConsumerQueues {
  return {
    forQueue: (queueName) => ({
      health: () => Promise.resolve(ok({ consumers: consumers[queueName] ?? 0 })),
    }),
  };
}

/** Every pipeline queue with one consumer. */
const ATTENDED = Object.fromEntries(PUBLISH_PIPELINE_QUEUES.map((queueName) => [queueName, 1]));

function makeManager() {
  return createHealthCheckManager(undefined, new NoopBackgroundTaskScheduler());
}

describe("the consumer checks of the publish pipeline", () => {
  it("names one dependency for each queue of the pipeline", () => {
    const names = registerPublishConsumerChecks(makeManager(), makeQueues(ATTENDED));

    expect(names).toEqual(PUBLISH_PIPELINE_QUEUES.map((queueName) => `consumer:${queueName}`));
  });

  it("is ready while every queue of the pipeline has a consumer", async () => {
    const manager = makeManager();
    const names = registerPublishConsumerChecks(manager, makeQueues(ATTENDED));

    const verdict = await evaluateReadiness(manager, names);

    expect(verdict).toEqual({ ready: true, unhealthyDependencies: [] });
  });

  it.each(PUBLISH_PIPELINE_QUEUES)(
    "is not ready, and names it, when nothing consumes %s",
    async (queueName) => {
      const manager = makeManager();
      const names = registerPublishConsumerChecks(
        manager,
        makeQueues({ ...ATTENDED, [queueName]: 0, "another-queue": 1 })
      );

      const verdict = await evaluateReadiness(manager, names);

      expect(verdict).toEqual({ ready: false, unhealthyDependencies: [`consumer:${queueName}`] });
    }
  );

  it("reports the whole process unhealthy when a queue has no consumer", async () => {
    const manager = makeManager();
    registerPublishConsumerChecks(manager, makeQueues({}));

    const report = await manager.checkAll();

    expect({
      overall: report.overall,
      dependencies: report.dependencies.map(({ name, type, critical, status }) => ({
        name,
        type,
        critical,
        status,
      })),
    }).toEqual({
      overall: "unhealthy",
      dependencies: PUBLISH_PIPELINE_QUEUES.map((queueName) => ({
        name: `consumer:${queueName}`,
        type: "queue",
        critical: true,
        status: "unhealthy",
      })),
    });
  });
});
