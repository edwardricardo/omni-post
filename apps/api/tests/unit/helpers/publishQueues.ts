/**
 * @file publishQueues.ts
 * @description The queues the publishing saga is given in a test: the publish queue alone, so a saga
 *   that asks for another ends its test. It imports no test runner, so both tiers use it.
 * @layer infrastructure
 */

/**
 * @description Puts one queue behind the name of the publish queue.
 * @param queue - Gives the queue, asked when the saga asks.
 * @returns The queues, by name.
 */
export function publishQueues<Q>(queue: () => Q): { forQueue(queueName: string): Q } {
  return {
    forQueue: (queueName) => {
      if (queueName !== "publish") throw new Error(`the saga asked for the queue ${queueName}`);
      return queue();
    },
  };
}
