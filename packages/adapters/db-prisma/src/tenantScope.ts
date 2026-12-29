/**
 * @file tenantScope.ts
 * @description The run-time check every tenant-scoped lookup of this package makes on the tenant
 *              it is given, before any query, and the read of a post under that tenant.
 * @layer infrastructure
 */
import type { Prisma, PrismaClient } from "@infra/prisma";
import { withGucBoundTransaction } from "@infra/prisma/extensions/tenantGuc.js";
import { createLogger } from "@observability/logger";

const logger = createLogger("adapter:db-prisma:tenant-scope");

/**
 * @function isUsableId
 * @description True when an identifier is a string that holds more than blanks.
 *              Worker callers cast unvalidated BullMQ JSON, and Prisma silently
 *              DROPS an `undefined` from a `where` clause — so
 *              `{ accountId: undefined }` would widen a tenant-scoped query to
 *              every tenant; a value of blanks only names no tenant and no row,
 *              so it is refused before any query as well. This runtime guard is
 *              what TypeScript cannot enforce across that boundary.
 * @param value - Candidate identifier from an untyped job payload.
 * @returns Whether the value is safe to use as a query predicate.
 */
export function isUsableId(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * @function readUnderTenant
 * @description Runs a read inside one transaction bound to the tenant it is for. A tenant that
 *              names none owns no row, so the read does not run and the answer is `null`, the
 *              same one an absent row gives. The callback names the tenant in its predicate too:
 *              the binding serves the `tenant_isolation` policies, which answer no row, with no
 *              error, to a session that binds no tenant, and the predicate isolates the read for
 *              a role the policies do not bind.
 * @param prisma - The Prisma client, which carries no tenant guard.
 * @param accountId - The tenant the read is for, from an untyped job payload.
 * @param operation - The repository method that reads, for the log entry of a refused read.
 * @param read - The read, over the bound transaction.
 * @returns What the read answers, or `null` when the tenant names none.
 */
export async function readUnderTenant<T>(
  prisma: PrismaClient,
  accountId: string,
  operation: string,
  read: (tx: Prisma.TransactionClient) => Promise<T | null>
): Promise<T | null> {
  if (!isUsableId(accountId)) {
    logger.error({ operation }, "Read refused: it was called without a tenant scope");
    return null;
  }
  return withGucBoundTransaction(prisma, accountId, read);
}
