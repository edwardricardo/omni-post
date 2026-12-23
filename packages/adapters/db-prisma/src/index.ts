/**
 * @file index.ts
 * @description Prisma repo adapter factory composing Project, Post, Channel,
 *              PublishLog and Thread sub-repositories into a single RepoPort.
 * @layer infrastructure
 */
import { checkDatabaseConnection } from "./resilience.js";
import type { PrismaClient } from "@infra/prisma";
import { ok, err, type Result } from "@shared/types";
import type { RepoPort } from "@ports/core";
import { createProjectRepository } from "./ProjectRepository.js";
import { createPostRepository } from "./PostRepository.js";
import { createChannelRepository, type ChannelCredentialsDecryptor } from "./ChannelRepository.js";
import { createPublishLogRepository } from "./PublishLogRepository.js";
import { createThreadRepository } from "./ThreadRepository.js";

export { createProjectRepository } from "./ProjectRepository.js";
export { createPostRepository } from "./PostRepository.js";
export { createChannelRepository, type ChannelCredentialsDecryptor } from "./ChannelRepository.js";
export { createPublishLogRepository } from "./PublishLogRepository.js";
export { createThreadRepository } from "./ThreadRepository.js";
export { PrismaMentionRepository } from "./MentionRepository.js";
// Post write side — the `@core/domain` aggregate adapters. Not to be confused with
// `createPostRepository` above: that is the `@ports/core` DTO factory composed into
// `createPrismaRepoAdapter`; these implement the domain `PostRepository` port (aggregate
// hydration, version CAS, transactional outbox) and the `UnitOfWork` port, and they take
// the tenant provider by constructor — never from an ambient import.
export { PrismaPostRepository } from "./post/PrismaPostRepository.js";
export { PostAggregateMapper, type PrismaPostWithRelations } from "./post/PostAggregateMapper.js";
export { PrismaOutboxWriter } from "./outbox/PrismaOutboxWriter.js";
export { PrismaUnitOfWork, type TransactionOptions } from "./unitofwork/PrismaUnitOfWork.js";
export { checkDatabaseConnection } from "./resilience.js";
export {
  mapProviderFromDB,
  mapProviderToDB,
  mapThreadStrategyFromDB,
  mapThreadStrategyToDB,
  mapTweetStatusFromDB,
  mapTweetStatusToDB,
  type Provider,
} from "./mappers.js";

/**
 * @function createPrismaRepoAdapter
 * @description Builds the Prisma implementation of `RepoPort` over an injected client: the
 *   sub-repositories and the ping the database health check asks.
 * @param options - The Prisma client and the optional decryptor of channel credentials.
 * @returns The repository port.
 */
export function createPrismaRepoAdapter(options: {
  prisma: PrismaClient;
  /** Receives each channel row's id with its envelope; see `ChannelCredentialsDecryptor`. */
  decryptChannelCredentials?: ChannelCredentialsDecryptor;
}): RepoPort {
  // Compose repositories from focused modules — each receives the injected client
  const projectRepo = createProjectRepository(options.prisma);
  const postRepo = createPostRepository(options.prisma);
  const channelRepo = createChannelRepository(
    options?.decryptChannelCredentials
      ? { decryptCredentials: options.decryptChannelCredentials }
      : {},
    options.prisma
  );
  const publishLogRepo = createPublishLogRepository(options.prisma);
  const threadRepo = createThreadRepository(options.prisma);

  return {
    // One attempt: the health check asks whether the database answers now, and its next refresh
    // is the retry.
    async ping(): Promise<Result<void, "DATABASE_ERROR">> {
      return (await checkDatabaseConnection(options.prisma))
        ? ok(undefined)
        : err("DATABASE_ERROR");
    },

    // Project methods
    ...projectRepo,

    // Post methods
    ...postRepo,

    // Channel methods
    ...channelRepo,

    // PublishLog methods
    ...publishLogRepo,

    // Thread & Tweet methods
    ...threadRepo,
  };
}
