/**
 * @file CredentialResolver.ts
 * @description Resolves a channel's provider credentials by looking up the
 *   persisted (encrypted) envelope from the channel repository, decrypting it,
 *   and returning the plaintext credentials object. The repository is supplied
 *   at construction time with the decryption function it needs, so this class
 *   stays free of crypto concerns. Provider adapters receive resolved
 *   credentials per-call rather than performing their own DB lookup. It also
 *   reads a failed lookup by its code, so the publish handler and the mention
 *   jobs act on the same three kinds of failure.
 * @layer infrastructure
 */

import {
  CREDENTIALS_ERRORS,
  RegisteredError,
  ok,
  err,
  type CodedError,
  type Result,
} from "@shared/types";

/**
 * What a failed lookup means to a worker that acts on it. Only credentials that are not found
 * concern the channel's own connection; the other two never mark it for reconnection.
 */
export const CREDENTIAL_FAILURE_KINDS = {
  /** The stored envelope does not decrypt with the keys this process holds: an operator's fault. */
  unreadable: "unreadable",
  /** The lookup failed, named no tenant, or answered a code no worker knows: a retry may pass. */
  lookupFailed: "lookup-failed",
  /** The caller's tenant holds no credentials for the channel. */
  notFound: "not-found",
} as const;

export type CredentialFailureKind =
  (typeof CREDENTIAL_FAILURE_KINDS)[keyof typeof CREDENTIAL_FAILURE_KINDS];

/**
 * @function classifyCredentialFailure
 * @description Reads a failed lookup by its code. Any code other than an unreadable envelope or
 *   absent credentials is a failed lookup, because that is the branch that marks nothing and lets
 *   a retry pass: a code the workers do not know must never send a Member to reconnect.
 * @param failure - The failure the resolver answered.
 * @returns The kind of failure the worker acts on.
 */
export function classifyCredentialFailure(failure: CodedError): CredentialFailureKind {
  switch (failure.code) {
    case CREDENTIALS_ERRORS.CREDENTIALS_UNREADABLE.code:
      return CREDENTIAL_FAILURE_KINDS.unreadable;
    case CREDENTIALS_ERRORS.CREDENTIALS_NOT_FOUND.code:
      return CREDENTIAL_FAILURE_KINDS.notFound;
    default:
      return CREDENTIAL_FAILURE_KINDS.lookupFailed;
  }
}

/**
 * The cause a failed lookup keeps for what the repository raised: the raised error itself, or, for
 * a value that is not an `Error`, an error that names the value's type. The value's content is
 * never quoted, because it may be anything the repository's dependencies held and the workers log
 * this cause with the failure.
 */
function causeOfRaise(raised: unknown): Error {
  if (raised instanceof Error) {
    return raised;
  }
  return new Error(`The channel repository raised a value of type ${typeof raised}, not an Error`);
}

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
   *   `CREDENTIALS_LOOKUP_FAILED` when the repository raises, with the raised
   *   error as its cause, or, for a raised value that is not an `Error`, a cause
   *   that names the value's type.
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
          cause: causeOfRaise(error),
        })
      );
    }
  }
}
