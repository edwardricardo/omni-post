/**
 * @file PrismaStyleGuideRuleRepository.ts
 * @description Prisma-backed adapter for the `StyleGuideRuleRepository`
 *              port. Read/write of the `vector(768)` `embedding` column
 *              uses `$queryRaw` / `$executeRaw` with the pgvector
 *              `::vector` cast.
 * @layer infrastructure
 */

import { ok, err, type Result } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import { Prisma } from "@infra/prisma";
import pgvector from "pgvector";
import { requireTenantContext } from "../../security/tenantContext.js";
import type {
  StyleGuideRule,
  StyleGuideRuleRepository,
  StyleGuideRuleRepositoryError,
  StyleGuideRuleUpsertInput,
} from "@core/domain/repositories/StyleGuideRuleRepository.js";

interface StyleGuideRuleRow {
  id: string;
  accountId: string;
  locale: string;
  rule: string;
  example: string | null;
  category: string | null;
  embedding: string | null;
  embeddingModel: string;
  createdAt: Date;
  updatedAt: Date;
}

function parseVector(raw: string | null): number[] | null {
  if (raw === null) return null;
  const parsed = pgvector.fromSql(raw);
  return Array.isArray(parsed) ? (parsed as number[]) : null;
}

function rowToRule(row: StyleGuideRuleRow): StyleGuideRule {
  return {
    id: row.id,
    accountId: row.accountId,
    locale: row.locale,
    rule: row.rule,
    example: row.example,
    category: row.category,
    embedding: parseVector(row.embedding),
    embeddingModel: row.embeddingModel,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaStyleGuideRuleRepository implements StyleGuideRuleRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method upsert
   * @description Writes one style-guide rule: the one the input's id names, or a new one when it
   *   names none. The embedding is written apart, by `updateEmbedding`.
   * @param input - The values to store
   * @returns The stored style-guide rule, its embedding left out (null) even when the row holds one, or `PERSISTENCE_ERROR` when the database refuses
   */
  async upsert(
    input: StyleGuideRuleUpsertInput
  ): Promise<Result<StyleGuideRule, StyleGuideRuleRepositoryError>> {
    try {
      // StyleGuideRule does not have a natural composite unique key, so we
      // upsert by id when supplied and create otherwise. Callers that wish
      // to enforce idempotency must supply the id.
      const saved = input.id
        ? await this.prisma.styleGuideRule.upsert({
            where: { id: input.id },
            update: {
              rule: input.rule,
              example: input.example ?? null,
              category: input.category ?? null,
            },
            create: {
              id: input.id,
              accountId: input.accountId,
              locale: input.locale,
              rule: input.rule,
              example: input.example ?? null,
              category: input.category ?? null,
            },
            select: {
              id: true,
              accountId: true,
              locale: true,
              rule: true,
              example: true,
              category: true,
              embeddingModel: true,
              createdAt: true,
              updatedAt: true,
            },
          })
        : await this.prisma.styleGuideRule.create({
            data: {
              accountId: input.accountId,
              locale: input.locale,
              rule: input.rule,
              example: input.example ?? null,
              category: input.category ?? null,
            },
            select: {
              id: true,
              accountId: true,
              locale: true,
              rule: true,
              example: true,
              category: true,
              embeddingModel: true,
              createdAt: true,
              updatedAt: true,
            },
          });

      return ok({
        ...saved,
        embedding: null,
      });
    } catch {
      return err("PERSISTENCE_ERROR");
    }
  }

  /**
   * @method findById
   * @description Reads one style-guide rule with its embedding.
   * @param id - The row's id
   * @returns The style-guide rule, `NOT_FOUND`, or `PERSISTENCE_ERROR` when the database refuses
   */
  async findById(id: string): Promise<Result<StyleGuideRule, StyleGuideRuleRepositoryError>> {
    try {
      const rows = await this.prisma.$queryRaw<StyleGuideRuleRow[]>(Prisma.sql`
        SELECT id, "accountId", locale, rule, example, category,
               embedding::text AS embedding,
               "embeddingModel", "createdAt", "updatedAt"
        FROM "StyleGuideRule"
        WHERE id = ${id}
        LIMIT 1
      `);
      const row = rows[0];
      if (!row) return err("NOT_FOUND");
      return ok(rowToRule(row));
    } catch {
      return err("PERSISTENCE_ERROR");
    }
  }

  /**
   * @method delete
   * @description Deletes one style-guide rule.
   * @param id - The row's id
   * @returns `ok` once deleted, `NOT_FOUND`, or `PERSISTENCE_ERROR` when the database refuses
   */
  async delete(id: string): Promise<Result<void, StyleGuideRuleRepositoryError>> {
    try {
      await this.prisma.styleGuideRule.delete({ where: { id } });
      return ok(undefined);
    } catch (error: unknown) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
        return err("NOT_FOUND");
      }
      return err("PERSISTENCE_ERROR");
    }
  }

  /**
   * @method listByAccountLocale
   * @description Reads every style-guide rule of an account in one locale, with its embedding.
   * @param accountId - The account the rows belong to
   * @param locale - The locale of the rows
   * @returns The rows, or `PERSISTENCE_ERROR` when the database refuses
   */
  async listByAccountLocale(
    accountId: string,
    locale: string
  ): Promise<Result<StyleGuideRule[], StyleGuideRuleRepositoryError>> {
    try {
      const rows = await this.prisma.$queryRaw<StyleGuideRuleRow[]>(Prisma.sql`
        SELECT id, "accountId", locale, rule, example, category,
               embedding::text AS embedding,
               "embeddingModel", "createdAt", "updatedAt"
        FROM "StyleGuideRule"
        WHERE "accountId" = ${accountId} AND locale = ${locale}
        ORDER BY "createdAt" ASC
      `);
      return ok(rows.map(rowToRule));
    } catch {
      return err("PERSISTENCE_ERROR");
    }
  }

  /**
   * @method updateEmbedding
   * @description Writes the embedding of one style-guide rule of the account the context is bound
   *   to.
   * @param id - The row's id
   * @param embedding - The vector, with as many values as the column holds
   * @param embeddingModel - The model that produced it
   * @returns `ok` once written, `NOT_FOUND` when the account has no such row, or `PERSISTENCE_ERROR` when the database refuses or no account is bound
   */
  async updateEmbedding(
    id: string,
    embedding: number[],
    embeddingModel: string
  ): Promise<Result<void, StyleGuideRuleRepositoryError>> {
    try {
      // Raw UPDATEs bypass the Prisma $extends tenant guard, so they MUST
      // carry an explicit accountId predicate against the bound
      // TenantContext (CWE-639). Layer 2 (RLS) covers UoW-wrapped callers,
      // but background callers without a tx still rely on this filter.
      const { accountId } = requireTenantContext();
      const vectorLiteral = pgvector.toSql(embedding) as string;
      const affected = await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "StyleGuideRule"
        SET embedding = ${vectorLiteral}::vector,
            "embeddingModel" = ${embeddingModel},
            "updatedAt" = NOW()
        WHERE id = ${id} AND "accountId" = ${accountId}
      `);
      if (affected === 0) return err("NOT_FOUND");
      return ok(undefined);
    } catch {
      return err("PERSISTENCE_ERROR");
    }
  }
}
