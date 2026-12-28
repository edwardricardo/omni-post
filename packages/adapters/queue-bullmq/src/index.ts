/**
 * @file index.ts
 * @description Barrel exports for the `@adapters/queue-bullmq` package —
 *              parametrised producer adapter, parametrised consumer adapter,
 *              `QueuePortRegistry` adapter, and the canonical `QUEUE_NAMES` constants.
 * @layer infrastructure
 */
export {
  createBullMQQueueAdapter,
  GCP_CLIENT_LIST_SENTINEL,
  type BullMQQueueAdapter,
  type BullMQQueueAdapterOptions,
} from "./queue-adapter.js";
export {
  createBullMQConsumerAdapter,
  type BullMQConsumerAdapter,
  type BullMQConsumerAdapterOptions,
} from "./consumer-adapter.js";
export {
  BullMQQueuePortRegistry,
  type BullMQQueuePortRegistryOptions,
} from "./queue-port-registry.js";
export {
  QUEUE_NAMES,
  PUBLISH_PIPELINE_QUEUES,
  type PublishPipelineQueueName,
  type QueueName,
} from "./constants.js";
