/**
 * @file ProjectRepository.ts
 * @description Prisma-backed repository for Project entities — lists the projects of an account.
 * @layer infrastructure
 */
import { ok, err, type Result } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import { withGucBoundTransaction } from "@infra/prisma/extensions/tenantGuc.js";
import { createLogger } from "@observability/logger";

const logger = createLogger("adapter:db-prisma:project");

/**
 * @function createProjectRepository
 * @description Builds the project repository over an injected Prisma client.
 *
 * `Project` is RLS-covered, and this package is shared with the workers, where no request-scoped
 * tenant context exists to bind from. So every statement that touches it runs inside a
 * transaction that binds `app.account_id` EXPLICITLY from the account the caller already passed
 * — the pattern `ChannelRepository` established here, applied to the second covered table this
 * package reads. Under a role that cannot bypass row security an unbound read returns nothing,
 * silently, so binding is what keeps these methods answering at all after the cutover.
 * @param prisma - The Prisma client.
 * @returns The project repository's operations.
 */
export function createProjectRepository(prisma: PrismaClient) {
  return {
    async getProjectsByAccount(
      accountId: string
    ): Promise<
      Result<
        Array<{ id: string; name: string; accountId: string; createdAt: Date }>,
        "DATABASE_ERROR"
      >
    > {
      try {
        const projects = await withGucBoundTransaction(prisma, accountId, async (tx) =>
          tx.project.findMany({
            where: { accountId },
            orderBy: { createdAt: "desc" },
            select: {
              id: true,
              name: true,
              accountId: true,
              createdAt: true,
            },
          })
        );

        return ok(projects);
      } catch (error) {
        logger.error({ err: error }, "getProjectsByAccount error");
        return err("DATABASE_ERROR");
      }
    },
  };
}
