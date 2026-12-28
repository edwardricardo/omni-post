/**
 * @file transactionalClients.ts
 * @description The double of a Prisma client and of the second client an interactive transaction
 *   runs on, for the suites that hold a repository to the Unit of Work's transaction.
 * @layer infrastructure
 */
import { vi } from "vitest";
import type { PrismaUnitOfWork } from "@adapters/db-prisma";

/** A tenant provider that reports no context, so the Unit of Work binds no GUC. */
export const NO_TENANT: ConstructorParameters<typeof PrismaUnitOfWork>[1] = {
  getTenantContext: () => undefined,
  getSystemContext: () => undefined,
};

/**
 * @description A base client whose `$transaction` hands its callback a second double, as Prisma
 *   hands an interactive transaction its own client: a call that lands on `tx` ran inside the
 *   transaction.
 * @param makeClient - Builds one double of the delegates the suite's repository calls
 * @returns The base client, and the client its transactions run on
 */
export function makeClientsWithTransaction<T extends object>(makeClient: () => T) {
  const tx = makeClient();
  const base = {
    ...makeClient(),
    $transaction: vi.fn(async (work: (client: T) => Promise<unknown>) => work(tx)),
  };
  return { base, tx };
}
