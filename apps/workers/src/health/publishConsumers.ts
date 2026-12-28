/**
 * @file publishConsumers.ts
 * @description Puts a critical health check on every queue the publish pipeline enqueues to: with
 *   no consumer on one of them, each post sent to it would wait with nothing to say so.
 * @layer infrastructure
 */
import { PUBLISH_PIPELINE_QUEUES } from "@adapters/queue-bullmq";
import { ConsumerPresenceHealthChecker, type HealthCheckManager } from "@monitoring/health-checks";
import { publishConsumerDependencyName } from "./readiness.js";

/** The queues the checks ask, by name. */
export interface ConsumerQueues {
  forQueue(queueName: string): ConstructorParameters<typeof ConsumerPresenceHealthChecker>[1];
}

/**
 * @description Registers one consumer check for each queue of `PUBLISH_PIPELINE_QUEUES`, so a queue
 *   added to the pipeline adds a readiness requirement by construction.
 * @param manager - The health manager of the process.
 * @param queues - Where each check finds its queue.
 * @returns The names the checks are registered under, for the readiness verdict to ask for.
 */
export function registerPublishConsumerChecks(
  manager: Pick<HealthCheckManager, "register">,
  queues: ConsumerQueues
): string[] {
  return PUBLISH_PIPELINE_QUEUES.map((queueName) => {
    const dependencyName = publishConsumerDependencyName(queueName);
    manager.register(
      dependencyName,
      new ConsumerPresenceHealthChecker(queueName, queues.forQueue(queueName)),
      { type: "queue", critical: true }
    );
    return dependencyName;
  });
}
