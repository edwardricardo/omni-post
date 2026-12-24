/**
 * @file PrismaBrandVoiceRepository.ts
 * @description Prisma implementation of BrandVoiceRepository. Uses upsert to enforce
 *              the one-brand-voice-per-account constraint at the DB level.
 * @layer infrastructure
 */

import { PrismaUnitOfWork } from "@adapters/db-prisma";
import type { Prisma, PrismaClient } from "@infra/prisma";
import type {
  BrandVoiceRepository,
  BrandVoiceData,
} from "@core/domain/repositories/BrandVoiceRepository.js";

export class PrismaBrandVoiceRepository implements BrandVoiceRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * The client of the unit of work in progress, else the base one. A write on the base client while
   * a unit of work is open runs on another connection, which holds no tenant scope: the row policy
   * refuses it, and it would not roll back with the rest.
   */
  private getClient(): PrismaClient | Prisma.TransactionClient {
    return PrismaUnitOfWork.getTransactionClient() ?? this.prisma;
  }

  /**
   * @method findByAccountId
   * @description Reads the voice of an Organization.
   * @param accountId - The Organization
   * @returns Its voice, or null when it has none
   */
  async findByAccountId(accountId: string): Promise<BrandVoiceData | null> {
    const row = await this.getClient().brandVoice.findUnique({ where: { accountId } });
    return row ? this.toData(row) : null;
  }

  /**
   * @method upsert
   * @description Creates the voice of an Organization, or replaces the one it has.
   * @param data - What the voice holds
   * @returns The stored voice
   */
  async upsert(
    data: Omit<BrandVoiceData, "id" | "createdAt" | "updatedAt">
  ): Promise<BrandVoiceData> {
    const row = await this.getClient().brandVoice.upsert({
      where: { accountId: data.accountId },
      create: {
        accountId: data.accountId,
        name: data.name,
        systemPrompt: data.systemPrompt,
        tone: data.tone,
        examples: data.examples,
        isActive: data.isActive,
      },
      update: {
        name: data.name,
        systemPrompt: data.systemPrompt,
        tone: data.tone,
        examples: data.examples,
        isActive: data.isActive,
      },
    });
    return this.toData(row);
  }

  /**
   * @method deleteByAccountId
   * @description Deletes the voice of an Organization, if it has one.
   * @param accountId - The Organization
   */
  async deleteByAccountId(accountId: string): Promise<void> {
    await this.getClient().brandVoice.deleteMany({ where: { accountId } });
  }

  private toData(row: {
    id: string;
    accountId: string;
    name: string;
    systemPrompt: string;
    tone: string[];
    examples: string[];
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
  }): BrandVoiceData {
    return {
      id: row.id,
      accountId: row.accountId,
      name: row.name,
      systemPrompt: row.systemPrompt,
      tone: row.tone,
      examples: row.examples,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}
