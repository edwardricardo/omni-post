/**
 * @file PublishLogRepository.ts
 * @description Prisma-backed repository for PublishLog entities — upserts and looks up by
 *              dedupe key, and maps provider enums to/from DB form.
 * @layer infrastructure
 */
import { ok, err, type Result } from "@shared/types";
import type { PublishLog, LogPublishInput } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { mapProviderFromDB, mapProviderToDB } from "./mappers.js";
import { createLogger } from "@observability/logger";

const logger = createLogger("adapter:db-prisma:publish-log");

/**
 * @function createPublishLogRepository
 * @description Builds the publish-log repository over an injected Prisma client.
 * @param prisma - The Prisma client.
 * @returns The publish-log repository's operations.
 */
export function createPublishLogRepository(prisma: PrismaClient) {
  return {
    async logPublish(input: LogPublishInput): Promise<Result<PublishLog, "DATABASE_ERROR">> {
      try {
        const log = await prisma.publishLog.upsert({
          where: { dedupeKey: input.dedupeKey },
          update: {
            status: input.status,
            payload: JSON.parse(JSON.stringify(input.payload)),
          },
          create: {
            postId: input.postId,
            provider: mapProviderToDB(input.provider),
            channelId: input.channelId,
            status: input.status,
            payload: JSON.parse(JSON.stringify(input.payload)),
            dedupeKey: input.dedupeKey,
          },
        });

        const result: PublishLog = {
          id: log.id,
          postId: log.postId,
          provider: mapProviderFromDB(log.provider),
          channelId: log.channelId,
          status: log.status as "QUEUED" | "RUNNING" | "OK" | "ERR",
          payload: log.payload as Record<string, unknown>,
          dedupeKey: log.dedupeKey,
          createdAt: log.createdAt,
        };

        return ok(result);
      } catch (error) {
        logger.error({ err: error }, "logPublish error");
        return err("DATABASE_ERROR");
      }
    },

    async getLogByDedupeKey(
      dedupeKey: string
    ): Promise<Result<PublishLog | null, "DATABASE_ERROR">> {
      try {
        const log = await prisma.publishLog.findUnique({
          where: { dedupeKey },
        });

        if (!log) {
          return ok(null);
        }

        const result: PublishLog = {
          id: log.id,
          postId: log.postId,
          provider: mapProviderFromDB(log.provider),
          channelId: log.channelId,
          status: log.status as "QUEUED" | "RUNNING" | "OK" | "ERR",
          payload: log.payload as Record<string, unknown>,
          dedupeKey: log.dedupeKey,
          createdAt: log.createdAt,
        };

        return ok(result);
      } catch (error) {
        logger.error({ err: error }, "getLogByDedupeKey error");
        return err("DATABASE_ERROR");
      }
    },
  };
}
