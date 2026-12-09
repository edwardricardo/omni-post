/**
 * @file MentionRepository.ts
 * @description Prisma adapter implementing the `@core/domain` MentionRepository
 *   command port: provider dedup lookup + insert of ingested brand mentions.
 *   Canonical full-domain adapter (consumed by the mention-ingest worker). The
 *   read side stays in the API-side query repository.
 * @layer infrastructure
 */

import type { PrismaClient, $Enums, Mention } from "@infra/prisma";
import {
  SYSTEM_TENANT_SCOPE,
  withGucBoundTransaction,
} from "@infra/prisma/extensions/tenantGuc.js";
import { type Result, ok, err } from "@shared/types";
import { type MentionRepository } from "@core/domain/repositories/MentionRepository.js";
import {
  MentionAggregate,
  type MentionState,
  type MentionSentimentLabel,
} from "@core/domain/aggregates/MentionAggregate.js";
import { MentionId } from "@core/domain/value-objects/MentionId.js";
import { AccountId, ProjectId } from "@core/domain/value-objects/EntityId.js";
import { type ProviderType } from "@core/domain/value-objects/Provider.js";

/**
 * @class PrismaMentionRepository
 * @description Implements the MentionRepository command port over Prisma.
 */
export class PrismaMentionRepository implements MentionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method findByProviderExternalId
   * @description Provider dedup lookup by (provider, externalId).
   *
   *   Bound under the SYSTEM scope, not a tenant scope, because `(provider, externalId)` is
   *   UNIQUE ACROSS TENANTS: the probe exists to decide whether this provider item has been
   *   ingested at all, so it has no account to pre-scope to and a tenant-scoped probe would
   *   answer "new" for an item another tenant already holds. That answer is not harmless —
   *   `save` treats the resulting P2002 as success, so the ingest would report a mention id that
   *   was never persisted.
   *
   *   Residual, named rather than hidden: this projection is not narrow — it reconstitutes the
   *   whole aggregate, so another tenant's row is materialised in memory for the duration of the
   *   check. Its one consumer (`IngestMentionUseCase`) reads only `existing.id` and returns
   *   `isNew: false`. Narrowing it changes the port's return type and the dedup contract with it,
   *   which is a behaviour change that needs its own test rather than a quiet edit inside a
   *   wiring conversion.
   * @param provider - The provider the mention was ingested from.
   * @param externalId - The provider's own identifier of the mention.
   * @returns The mention any tenant already holds for that pair, or null when none does.
   */
  async findByProviderExternalId(
    provider: ProviderType,
    externalId: string
  ): Promise<MentionAggregate | null> {
    const row = await withGucBoundTransaction(this.prisma, SYSTEM_TENANT_SCOPE, async (tx) =>
      tx.mention.findFirst({
        where: { provider: provider as $Enums.Provider, externalId },
      })
    );
    if (!row) {
      return null;
    }
    return this.toDomain(row);
  }

  /**
   * @method save
   * @description Insert a new mention. The unique (provider, externalId)
   *   constraint makes this idempotent: a concurrent insert (P2002) is treated
   *   as success (the mention already exists).
   *
   *   Bound to the mention's OWN account — the aggregate carries it, so this write needs no
   *   discovery and gets no bypass. `Mention` is RLS-covered, and the policy's WITH CHECK arm
   *   refuses an insert whose `accountId` disagrees with the bound scope, which is what makes
   *   the binding a second enforcement of the tenant rather than a formality.
   * @param mention - The ingested mention, carrying its own account.
   * @returns Nothing on success, an existing mention included; the error when the insert failed
   *          for any other reason.
   */
  async save(mention: MentionAggregate): Promise<Result<void, Error>> {
    try {
      await withGucBoundTransaction(this.prisma, mention.accountId.value, async (tx) =>
        tx.mention.create({
          data: {
            id: mention.id.value,
            accountId: mention.accountId.value,
            projectId: mention.projectId.value,
            provider: mention.provider as $Enums.Provider,
            externalId: mention.externalId,
            ...(mention.trackedTermId !== null && { trackedTermId: mention.trackedTermId }),
            authorName: mention.authorName,
            ...(mention.authorHandle !== null && { authorHandle: mention.authorHandle }),
            ...(mention.authorAvatarUrl !== null && {
              authorAvatarUrl: mention.authorAvatarUrl,
            }),
            authorProviderId: mention.authorProviderId,
            ...(mention.url !== null && { url: mention.url }),
            body: mention.body,
            ...(mention.lang !== null && { lang: mention.lang }),
            mediaUrls: [...mention.mediaUrls],
            providerCreatedAt: mention.providerCreatedAt,
          },
        })
      );
      return ok(undefined);
    } catch (error: unknown) {
      // Unique (provider, externalId) violation → already ingested (idempotent).
      if (
        error !== null &&
        typeof error === "object" &&
        (error as { code?: string }).code === "P2002"
      ) {
        return ok(undefined);
      }
      return err(error instanceof Error ? error : new Error("Failed to save mention"));
    }
  }

  /**
   * @method toDomain
   * @description Reconstitutes a Mention aggregate from a row of the generated `Mention` model,
   *   which stays inside this adapter. Uses fromStringUnsafe for IDs (already validated in the DB).
   */
  private toDomain(row: Mention): MentionAggregate {
    const state: MentionState = {
      id: MentionId.fromStringUnsafe(row.id),
      accountId: AccountId.fromStringUnsafe(row.accountId),
      projectId: ProjectId.fromStringUnsafe(row.projectId),
      provider: row.provider as ProviderType,
      externalId: row.externalId,
      trackedTermId: row.trackedTermId,
      authorName: row.authorName,
      authorHandle: row.authorHandle,
      authorAvatarUrl: row.authorAvatarUrl,
      authorProviderId: row.authorProviderId,
      url: row.url,
      body: row.body,
      lang: row.lang,
      mediaUrls: [...row.mediaUrls],
      sentimentScore: row.sentimentScore !== null ? Number(row.sentimentScore.toString()) : null,
      sentimentLabel: row.sentimentLabel as MentionSentimentLabel | null,
      providerCreatedAt: row.providerCreatedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      version: 0,
    };
    return MentionAggregate.reconstitute(state);
  }
}
