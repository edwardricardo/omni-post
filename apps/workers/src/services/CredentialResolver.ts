/**
 * @file CredentialResolver.ts
 * @description Resolves a channel's provider credentials by looking up the
 *   persisted (encrypted) envelope from the channel repository, decrypting it,
 *   and returning the plaintext credentials object. The repository is supplied
 *   at construction time with the decryption function it needs, so this class
 *   stays free of crypto concerns. Provider adapters receive resolved
 *   credentials per-call rather than performing their own DB lookup.
 * @layer infrastructure
 */

import { CREDENTIALS_ERRORS, RegisteredError, ok, err, type Result } from "@shared/types";

/**
 * Minimal port the resolver consumes. Concrete implementations
 * (e.g. `createPrismaRepoAdapter` from `@adapters/db-prisma`) already satisfy
 * this contract by returning channels with the credentials field decrypted,
 * and fail with a registered error of the `credentials` domain.
 */
export interface ChannelCredentialsRepository {
  getChannelsByIds(
    ids: string[],
    accountId: string
  ): Promise<Result<Array<{ id: string; credentials: unknown }>, RegisteredError>>;
}

/**
 * @class CredentialResolver
 * @description Orchestrates channel-credentials retrieval. Every failure is a
 *   registered error recognised by its code, and a failed lookup is never
 *   reported as credentials that are absent: the repository's own failure is
 *   passed on unchanged, whatever its code.
 */
export class CredentialResolver {
  constructor(private readonly repo: ChannelCredentialsRepository) {}

  /**
   * @method resolve
   * @description Resolve plaintext credentials for the given channel id, scoped
   *   to the caller's tenant. The `accountId` is forwarded to the guarded
   *   repository so the lookup is tenant-scoped: a channel owned by a
   *   different tenant returns zero rows and therefore nothing is ever
   *   decrypted.
   * @param channelId - Channel whose credentials are requested.
   * @param accountId - Tenant scope of the caller; the lookup is confined to it.
   * @returns Plaintext credentials on success. On failure: the repository's own
   *   error unchanged (`CREDENTIALS_UNREADABLE`, `CREDENTIALS_LOOKUP_FAILED`,
   *   `CREDENTIALS_LOOKUP_SCOPE_MISSING` or any other); `CREDENTIALS_NOT_FOUND`
   *   when the caller's tenant holds no such channel or its credentials are empty;
   *   `CREDENTIALS_LOOKUP_FAILED`, with the raised error as its cause, when the
   *   repository raises.
   */
  async resolve(channelId: string, accountId: string): Promise<Result<unknown, RegisteredError>> {
    try {
      const result = await this.repo.getChannelsByIds([channelId], accountId);
      if (!result.ok) {
        return err(result.error);
      }
      const channel = result.value[0];
      if (!channel || channel.credentials === undefined || channel.credentials === null) {
        return err(RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_NOT_FOUND));
      }
      return ok(channel.credentials);
    } catch (error: unknown) {
      return err(
        RegisteredError.of(CREDENTIALS_ERRORS.CREDENTIALS_LOOKUP_FAILED, {
          cause: error instanceof Error ? error : undefined,
        })
      );
    }
  }
}
