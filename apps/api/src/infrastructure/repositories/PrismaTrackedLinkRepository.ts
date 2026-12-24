/**
 * @file PrismaTrackedLinkRepository.ts
 * @description Prisma adapter implementing TrackedLinkRepository for link tracking.
 *              Receives PrismaClient via constructor injection.
 * @layer infrastructure
 */

import type { Prisma, PrismaClient } from "@infra/prisma";
import { type Result, ok, err } from "@shared/types";
import {
  type TrackedLinkRepository,
  type ClickStats,
  TrackedLink,
  type TrackedLinkProps,
  LinkClick,
  TrackedLinkId,
  ProjectId,
  EntityNotFoundError,
} from "@core/domain/index.js";
import { ShortCode } from "@core/domain/value-objects/ShortCode.js";
import { withSystemContext } from "../../security/tenantContext.js";
import { PrismaUnitOfWork } from "@adapters/db-prisma";
import { withTenantTransaction } from "../unitofwork/tenantTransaction.js";

/** The interactive-transaction client Prisma hands a `$transaction` callback. */
type TxClient = Prisma.TransactionClient;

/**
 * PrismaTrackedLinkRepository - Implements TrackedLinkRepository using Prisma
 *
 * This is an ADAPTER in the hexagonal architecture - it implements
 * the repository PORT defined in the domain layer.
 */
export class PrismaTrackedLinkRepository implements TrackedLinkRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Resolve the client the CURRENT call must run on: the Unit of Work's transaction client when
   * one is active in this async context, the injected base client otherwise. A write issued on
   * the base client while a unit of work is open runs on a DIFFERENT connection — outside the
   * caller's atomicity and outside the `app.account_id` the unit of work bound at tx start.
   * Under a superuser that only broke atomicity, silently; under the application role the
   * `tenant_isolation` policy refuses the row outright (SQLSTATE 42501).
   */
  private getClient(): PrismaClient | TxClient {
    return PrismaUnitOfWork.getTransactionClient() ?? this.prisma;
  }

  /**
   * @method save
   * @description Save a tracked link (create or update)
   *
   *   The existence probe and the write resolve the client ONCE, together: the pair is a
   *   check-then-act, and split across two connections the check can be true when the act runs
   *   against a row someone else already changed.
   * @param link - The tracked link
   * @returns Ok once written, or the error that stopped the write
   */
  async save(link: TrackedLink): Promise<Result<void, Error>> {
    try {
      const client = this.getClient();
      const exists = await client.trackedLink.findUnique({
        where: { id: link.id.value },
      });

      if (exists) {
        // Update existing link
        await client.trackedLink.update({
          where: { id: link.id.value },
          data: {
            clicks: link.clicks,
            isActive: link.isActive,
            utmSource: link.utmSource ?? null,
            utmMedium: link.utmMedium ?? null,
            utmCampaign: link.utmCampaign ?? null,
            utmContent: link.utmContent ?? null,
            utmTerm: link.utmTerm ?? null,
            campaignId: link.campaignId ?? null,
            updatedAt: new Date(),
          },
        });
      } else {
        // Create new link
        await client.trackedLink.create({
          data: {
            id: link.id.value,
            accountId: link.accountId,
            projectId: link.projectId.value,
            originalUrl: link.originalUrl,
            shortCode: link.shortCode.value,
            vanitySlug: link.vanitySlug ?? null,
            clicks: link.clicks,
            isActive: link.isActive,
            utmSource: link.utmSource ?? null,
            utmMedium: link.utmMedium ?? null,
            utmCampaign: link.utmCampaign ?? null,
            utmContent: link.utmContent ?? null,
            utmTerm: link.utmTerm ?? null,
            campaignId: link.campaignId ?? null,
            createdAt: link.createdAt,
            updatedAt: new Date(),
          },
        });
      }

      return ok(undefined);
    } catch (error) {
      return err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * @method findById
   * @description Find a tracked link by ID
   * @param id - The record's id
   * @returns The link, or EntityNotFoundError when none has that id
   */
  async findById(id: TrackedLinkId): Promise<Result<TrackedLink, EntityNotFoundError>> {
    const link = await this.prisma.trackedLink.findUnique({
      where: { id: id.value },
    });

    if (!link) {
      return err(new EntityNotFoundError("TrackedLink", id.value));
    }

    return ok(this.toDomain(link));
  }

  /**
   * @method findByShortCode
   * @description Find a tracked link by short code (or vanity slug)
   * @param code - The short code or vanity slug
   * @returns The link, or EntityNotFoundError when no link answers to the code
   */
  async findByShortCode(code: string): Promise<Result<TrackedLink, EntityNotFoundError>> {
    // Try to find by shortCode first, then by vanitySlug
    const link = await this.prisma.trackedLink.findFirst({
      where: {
        OR: [{ shortCode: code }, { vanitySlug: code }],
      },
    });

    if (!link) {
      return err(new EntityNotFoundError("TrackedLink", code));
    }

    return ok(this.toDomain(link));
  }

  /**
   * @method delete
   * @description Delete a tracked link
   * @param id - The record's id
   * @returns Ok, or EntityNotFoundError when no link has that id
   */
  async delete(id: TrackedLinkId): Promise<Result<void, EntityNotFoundError>> {
    // The probe runs INSIDE the transaction with the deletes, not before it. Two reasons, and
    // the second is what the runtime cutover exposed: the pair is a check-then-act, so split
    // across two connections the check can be true when the act runs against a row someone else
    // already changed; and a probe issued on the base client while a unit of work is open runs
    // on a connection that unit of work never bound `app.account_id` on, where the
    // `tenant_isolation` policy hides the row and the caller is told the link does not exist.
    //
    // Delete related clicks first (cascade should handle this, but explicit is safer). Joins the
    // caller's unit of work when one is open, so a deletion that is one step of a larger
    // operation rolls back with it instead of leaving the link gone.
    const found = await withTenantTransaction(this.prisma, async (tx) => {
      const exists = await tx.trackedLink.findUnique({
        where: { id: id.value },
      });

      if (!exists) {
        return false;
      }

      await tx.linkClick.deleteMany({
        where: { trackedLinkId: id.value },
      });
      await tx.trackedLink.delete({
        where: { id: id.value },
      });
      return true;
    });

    if (!found) {
      return err(new EntityNotFoundError("TrackedLink", id.value));
    }

    return ok(undefined);
  }

  /**
   * @method recordClick
   * @description Record a click event and increment the click counter
   * @param linkId - The tracked link's id
   * @param click - The click to record
   * @returns Ok once recorded, or the error that stopped the write
   */
  async recordClick(linkId: TrackedLinkId, click: LinkClick): Promise<Result<void, Error>> {
    try {
      // The redirect path has no unit of work of its own, so this normally opens the
      // transaction; going through the same helper as the rest of the repository means the
      // answer does not depend on which caller happens to arrive.
      await withTenantTransaction(this.prisma, async (tx) => {
        // Create click record
        await tx.linkClick.create({
          data: {
            id: click.id.value,
            trackedLinkId: linkId.value,
            timestamp: click.timestamp,
            referrer: click.referrer ?? null,
            userAgent: click.userAgent ?? null,
            ipAddress: click.ipAddress ?? null,
            country: click.country ?? null,
            city: click.city ?? null,
          },
        });
        // Increment click counter
        await tx.trackedLink.update({
          where: { id: linkId.value },
          data: {
            clicks: { increment: 1 },
            updatedAt: new Date(),
          },
        });
      });

      return ok(undefined);
    } catch (error) {
      return err(error instanceof Error ? error : new Error(String(error)));
    }
  }

  /**
   * @method getClickStats
   * @description Get click statistics for a link
   * @param linkId - The tracked link's id
   * @returns The link's click statistics
   */
  async getClickStats(linkId: TrackedLinkId): Promise<ClickStats> {
    // Get total clicks and click records
    const [link, clicks] = await Promise.all([
      this.prisma.trackedLink.findUnique({
        where: { id: linkId.value },
        select: { clicks: true },
      }),
      this.prisma.linkClick.findMany({
        where: { trackedLinkId: linkId.value },
        select: { country: true, timestamp: true },
      }),
    ]);

    // Count clicks by country
    const clicksByCountry: Record<string, number> = {};
    for (const click of clicks) {
      const country = click.country ?? "Unknown";
      clicksByCountry[country] = (clicksByCountry[country] ?? 0) + 1;
    }

    return {
      totalClicks: link?.clicks ?? 0,
      clicksByCountry,
    };
  }

  /**
   * @method isShortCodeAvailable
   * @description Check if a short code is available.
   *
   *   The short-code / vanity-slug namespace is GLOBAL (cross-tenant): the public
   *   redirect resolves it for anonymous visitors, so uniqueness must be checked
   *   across ALL accounts, not just the caller's. Under the caller's tenant
   *   context the guarded `findFirst` would inject `accountId` and MISS a foreign
   *   collision → a false "available" → a P2002 at insert time. Wrapping the probe
   *   in `withSystemContext` restores the global uniqueness semantics the public
   *   namespace requires. Returns a boolean only — zero data exposure.
   * @param code - The short code or vanity slug
   * @returns True when no link of any account uses the code
   */
  async isShortCodeAvailable(code: string): Promise<boolean> {
    return withSystemContext("shortcode-uniqueness-probe", async () => {
      const existing = await this.prisma.trackedLink.findFirst({
        where: {
          OR: [{ shortCode: code }, { vanitySlug: code }],
        },
      });

      return existing === null;
    });
  }

  /**
   * Map Prisma model to domain entity
   */
  private toDomain(link: {
    id: string;
    accountId: string;
    projectId: string;
    originalUrl: string;
    shortCode: string;
    vanitySlug: string | null;
    clicks: number;
    isActive: boolean;
    utmSource?: string | null;
    utmMedium?: string | null;
    utmCampaign?: string | null;
    utmContent?: string | null;
    utmTerm?: string | null;
    campaignId?: string | null;
    createdAt: Date;
    updatedAt: Date;
  }): TrackedLink {
    const shortCodeResult = ShortCode.fromString(link.shortCode);
    if (!shortCodeResult.ok) {
      throw new Error(`Invalid short code in database: ${link.shortCode}`);
    }

    const props: TrackedLinkProps = {
      id: TrackedLinkId.fromStringUnsafe(link.id),
      accountId: link.accountId,
      projectId: ProjectId.fromStringUnsafe(link.projectId),
      originalUrl: link.originalUrl,
      shortCode: shortCodeResult.value,
      ...(link.vanitySlug && { vanitySlug: link.vanitySlug }),
      clicks: link.clicks,
      isActive: link.isActive,
      ...(link.utmSource && { utmSource: link.utmSource }),
      ...(link.utmMedium && { utmMedium: link.utmMedium }),
      ...(link.utmCampaign && { utmCampaign: link.utmCampaign }),
      ...(link.utmContent && { utmContent: link.utmContent }),
      ...(link.utmTerm && { utmTerm: link.utmTerm }),
      ...(link.campaignId && { campaignId: link.campaignId }),
      createdAt: link.createdAt,
      updatedAt: link.updatedAt,
    };

    return TrackedLink.fromPersistence(props);
  }
}
