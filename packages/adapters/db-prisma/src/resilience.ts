/**
 * @file resilience.ts
 * @description The connection check of the Prisma adapter.
 * @layer infrastructure
 */
import { createLogger } from "@observability/logger";

const logger = createLogger("adapter:db-prisma:resilience");

/**
 * @description Checks that the database answers a trivial query; a failure is logged.
 * @param prisma - A client that runs a raw query
 * @returns True when the query succeeded
 */
export async function checkDatabaseConnection(prisma: {
  $queryRaw: (query: TemplateStringsArray) => Promise<unknown>;
}): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return true;
  } catch (error: unknown) {
    logger.error({ err: error }, "Database connection check failed");
    return false;
  }
}
