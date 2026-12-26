/**
 * @file PrismaRepurposeVariantAdapter.ts
 * @description Prisma adapter for RepurposeVariantPort. Loads proposals,
 *              retrieves post content, finds connected platforms, and persists
 *              generated variants.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import type { RepurposeVariantPort } from "@core/ai/RepurposeVariantPort.js";

export class PrismaRepurposeVariantAdapter implements RepurposeVariantPort {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method loadProposal
   * @description Reads the proposal's account and its source post and platform.
   * @param proposalId - The proposal's id
   * @returns The proposal, or null when none has that id
   */
  async loadProposal(proposalId: string): Promise<{
    id: string;
    accountId: string;
    sourcePostId: string;
    sourcePlatform: string;
  } | null> {
    const row = await this.prisma.repurposeProposal.findUnique({
      where: { id: proposalId },
      select: {
        id: true,
        accountId: true,
        sourcePostId: true,
        sourcePlatform: true,
      },
    });

    if (!row) return null;

    return {
      id: row.id,
      accountId: row.accountId,
      sourcePostId: row.sourcePostId,
      sourcePlatform: row.sourcePlatform,
    };
  }

  /**
   * @method getPostContent
   * @description Reads the body of the post's latest revision.
   * @param postId - The post's id
   * @returns The body, or null when the post has no content
   */
  async getPostContent(postId: string): Promise<string | null> {
    const content = await this.prisma.postContent.findFirst({
      where: { postId },
      select: { body: true },
      orderBy: { revision: "desc" },
    });

    return content?.body ?? null;
  }

  /**
   * @method getConnectedPlatforms
   * @description Lists the platforms of the account's channels, leaving out deleted channels and
   *   deleted projects.
   * @param accountId - The account's id
   * @returns Each platform once
   */
  async getConnectedPlatforms(accountId: string): Promise<string[]> {
    const channels = await this.prisma.channel.findMany({
      where: {
        project: { accountId, deletedAt: null },
        deletedAt: null,
      },
      select: { provider: true },
      distinct: ["provider"],
    });

    return channels.map((c) => c.provider);
  }

  /**
   * @method createVariant
   * @description Stores a generated variant with the status PENDING.
   * @param params - The proposal's id, and the variant's platform, content and hashtags
   */
  async createVariant(params: {
    proposalId: string;
    platform: string;
    content: string;
    hashtags: string[];
  }): Promise<void> {
    await this.prisma.repurposeVariant.create({
      data: {
        proposalId: params.proposalId,
        platform: params.platform as never,
        content: params.content,
        hashtags: params.hashtags,
        status: "PENDING",
      },
    });
  }

  /**
   * @method existingVariantPlatforms
   * @description Lists the platforms the proposal already has a variant for.
   * @param proposalId - The proposal's id
   * @returns Each platform once
   */
  async existingVariantPlatforms(proposalId: string): Promise<string[]> {
    const rows = await this.prisma.repurposeVariant.findMany({
      where: { proposalId },
      select: { platform: true },
      distinct: ["platform"],
    });

    return rows.map((r) => r.platform);
  }
}
