/**
 * @file ChannelRepository.ts
 * @description Prisma-backed repository for Channel entities — retrieves channels by ids and
 *              maps Prisma rows to the domain Channel shape. Channel credentials are stored
 *              as an encrypted envelope; the caller injects a decryptor, which receives each
 *              row's id with its envelope because the writer binds that id as AAD, so this
 *              package stays free of any specific crypto implementation.
 * @layer infrastructure
 */
import { CREDENTIALS_ERRORS, RegisteredError, ok, err, type Result } from "@shared/types";
import { causeOfStoreFailure } from "@core/domain/errors/RepositoryFailureError.js";
import type { Channel } from "@ports/core";
import type { PrismaClient } from "@infra/prisma";
import { setTenantGuc, SYSTEM_TENANT_SCOPE } from "@infra/prisma/extensions/tenantGuc.js";
import { mapProviderFromDB } from "./mappers.js";
import { createLogger } from "@observability/logger";

const logger = createLogger("adapter:db-prisma:channel");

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
function isUsableId(value: string): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Shape of the encrypted credentials envelope persisted on the Channel row.
 * Mirrors the four columns added by the Channel.credentials encryption migration.
 */
export interface EncryptedChannelCredentialsEnvelope {
  credentialsCiphertext: string;
  credentialsIv: string;
  credentialsAuthTag: string;
  credentialsKeyVersion: number;
}

/** What the decryptor receives for one row: its envelope and the id its AAD binds. */
export interface ChannelCredentialsDecryptInput {
  /** The row's primary key, bound as AAD when the envelope was written. */
  readonly channelId: string;
  /** The row's four envelope columns. */
  readonly envelope: EncryptedChannelCredentialsEnvelope;
}

/**
 * Unwraps one row's envelope into the plaintext credentials object provider adapters
 * consume. Throws when the envelope does not decrypt (unknown key version, another
 * row's id, tampered bytes); `getChannelsByIds` then logs the row and fails the lookup
 * with `CREDENTIALS_UNREADABLE`.
 */
export type ChannelCredentialsDecryptor = (
  input: ChannelCredentialsDecryptInput
) => Record<string, unknown>;

export interface CreateChannelRepositoryOptions {
  /**
   * Decryptor supplied by the application composition root. When omitted (e.g. tests
   * that do not exercise credentials), `getChannelsByIds` returns an empty credentials
   * object.
   */
  decryptCredentials?: ChannelCredentialsDecryptor;
}

/**
 * @function createChannelRepository
 * @description Builds the channel half of the Prisma `RepoPort`: the tenant-scoped batch
 *              lookup that decrypts each row's credentials, and the owner lookup that reads
 *              the `accountId` column only.
 * @param options - The decryptor the composition root supplies; without one, every channel
 *                  comes back with an empty credentials object.
 * @param prisma - The injected client; every query runs in a transaction that binds the
 *                 tenant GUC first.
 * @returns The repository's two channel methods.
 */
export function createChannelRepository(
  options: CreateChannelRepositoryOptions = {},
  prisma: PrismaClient
) {
  const { decryptCredentials } = options;
  return {
    async getChannelsByIds(
      ids: string[],
      accountId: string
    ): Promise<Result<Channel[], RegisteredError>> {
      if (!isUsableId(accountId)) {
        logger.error("getChannelsByIds called without a tenant scope");
        return err(RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_SCOPE_MISSING));
      }
      try {
        // Bind the RLS GUC and scope the lookup by the caller's tenant in the
        // same transaction: the explicit `accountId` predicate is today's active
        // isolation (the worker role bypasses RLS), and `setTenantGuc` keeps the
        // path correct under a future NOBYPASSRLS role without a second change.
        const channels = await prisma.$transaction(async (tx) => {
          await setTenantGuc(tx, accountId);
          return tx.channel.findMany({
            where: { id: { in: ids }, accountId },
          });
        });

        const mapped: Channel[] = [];
        for (const ch of channels) {
          const credentials = decryptCredentials
            ? decryptRowCredentials(decryptCredentials, ch)
            : ok({});
          if (!credentials.ok) return err(credentials.error);
          mapped.push({
            id: ch.id,
            projectId: ch.projectId,
            provider: mapProviderFromDB(ch.provider),
            handle: ch.handle,
            credentials: credentials.value,
          });
        }

        return ok(mapped);
      } catch (error) {
        // Nothing raised in this block carries a plaintext credential: the query's parameters
        // are ids, the rows it reads hold the encrypted envelope and no plaintext, the decrypt
        // step answers a result instead of raising, and the provider mapping reads the provider
        // column alone. A raised `Error` is therefore carried as the cause and logged. Any other
        // raised value may be any data, an envelope column included, so the cause and the log
        // line keep only its type.
        const cause = causeOfStoreFailure(error);
        const failure = RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED, {
          cause,
        });
        logger.error({ err: cause, code: failure.code }, "getChannelsByIds error");
        return err(failure);
      }
    },

    async getChannelOwnerAccountId(
      channelId: string
    ): Promise<Result<string | null, "DATABASE_ERROR">> {
      if (!isUsableId(channelId)) {
        // A malformed job can never resolve an owner, so this is terminal (no
        // owner) rather than a transient DB fault the caller should retry.
        logger.error("getChannelOwnerAccountId called without a channelId");
        return ok(null);
      }
      try {
        // Bound under the SYSTEM scope, not a tenant scope: this lookup exists
        // to DISCOVER the tenant, so it has none to bind yet — and under a
        // hardened NOBYPASSRLS role an unbound GUC makes the policy hide every
        // row, which would fail every legacy job. Safe because it is a
        // primary-key ownership lookup that selects the `accountId` column ONLY
        // — never the encrypted credential envelope — so it cannot leak
        // plaintext across tenants.
        const row = await prisma.$transaction(async (tx) => {
          await setTenantGuc(tx, SYSTEM_TENANT_SCOPE);
          return tx.channel.findUnique({
            where: { id: channelId },
            select: { accountId: true },
          });
        });
        return ok(row?.accountId ?? null);
      } catch (error) {
        logger.error({ err: error }, "getChannelOwnerAccountId error");
        return err("DATABASE_ERROR");
      }
    },
  };
}

/**
 * @function decryptRowCredentials
 * @description Decrypts one channel row's envelope with that row's own id. A failure is
 *              logged once, by its code, the channel id and the key version, with the
 *              decryptor's reason and never the envelope, so an unreadable row is told apart
 *              from a missing one in the logs; the caller fails the whole lookup with it. The
 *              error carries no cause: this log line is the one place the reason is written.
 * @param decrypt - The injected decryptor.
 * @param row - The channel row: its id and its four envelope columns.
 * @returns The plaintext credentials, or `CREDENTIALS_UNREADABLE` with the row's key version
 *          once the failure is logged.
 */
function decryptRowCredentials(
  decrypt: ChannelCredentialsDecryptor,
  row: EncryptedChannelCredentialsEnvelope & { readonly id: string }
): Result<Record<string, unknown>, RegisteredError> {
  try {
    return ok(
      decrypt({
        channelId: row.id,
        envelope: {
          credentialsCiphertext: row.credentialsCiphertext,
          credentialsIv: row.credentialsIv,
          credentialsAuthTag: row.credentialsAuthTag,
          credentialsKeyVersion: row.credentialsKeyVersion,
        },
      })
    );
  } catch (error: unknown) {
    const failure = RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE, {
      keyVersion: row.credentialsKeyVersion,
    });
    logger.error(
      {
        code: failure.code,
        channelId: row.id,
        keyVersion: row.credentialsKeyVersion,
        reason: error instanceof Error ? error.message : "non-Error thrown by the decryptor",
      },
      "getChannelsByIds: channel credentials could not be decrypted"
    );
    return err(failure);
  }
}
