/**
 * @file publishPipelineQueues.type-test.ts
 * @description Compile-time pin of the queues the publishing saga may enqueue to. The workers'
 *   readiness requires a consumer for each queue of `PUBLISH_PIPELINE_QUEUES` and for no other, so a
 *   saga that sent a job to a queue outside that set would leave a post waiting with every check
 *   green. The configuration of `SagaIntegration` refuses such a name.
 *
 *   `@ts-expect-error` is red in both directions: while the name is refused the suppression is used;
 *   if the configuration ever accepts any queue, TypeScript raises TS2578 and this file stops
 *   compiling. `tsconfig.type-tests.json` compiles it, through the package's `typecheck`.
 * @layer infrastructure
 */
import { QUEUE_NAMES } from "@adapters/queue-bullmq";
import type { QueuePortRegistry } from "@ports/core";
import type { SagaIntegrationConfig } from "../../../src/saga/SagaIntegration.js";
import type {} from "../../../src/types/fastify.js";

declare const queues: SagaIntegrationConfig["queues"];
declare const registry: QueuePortRegistry;

/** The registry the composition root holds serves the saga as it is. */
export const served: SagaIntegrationConfig["queues"] = registry;

/** The publish queue belongs to the pipeline. */
export const publish = queues.forQueue(QUEUE_NAMES.PUBLISH);

/** A queue of another feature does not. */
// @ts-expect-error -- "analytics-aggregation" is no queue of the publish pipeline
export const analytics = queues.forQueue(QUEUE_NAMES.ANALYTICS_AGGREGATION);

/** Neither does a name known only at run time. */
// @ts-expect-error -- a plain string is no queue of the publish pipeline
export const unknownName = queues.forQueue(String(QUEUE_NAMES.PUBLISH));
