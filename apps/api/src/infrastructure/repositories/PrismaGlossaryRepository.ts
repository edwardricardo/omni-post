/**
 * @file PrismaGlossaryRepository.ts
 * @description Prisma-backed adapter for the `GlossaryRepository` port.
 *              The `embedding` column is `vector(768)` and Prisma marks
 *              it `Unsupported`, so it is read and written via
 *              `$queryRaw` / `$executeRaw` with the canonical pgvector
 *              cast `::vector`.
 * @layer infrastructure
 */

import { ok, err, type Result } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import { Prisma } from "@infra/prisma";
import pgvector from "pgvector";
import { requireTenantContext } from "../../security/tenantContext.js";
import type {
  GlossaryEntry,
  GlossaryEntryUpsertInput,
  GlossaryRepository,
  GlossaryRepositoryError,
} from "@core/domain/repositories/GlossaryRepository.js";

interface GlossaryRow {
  id: string;
  accountId: string;
  locale: string;
  term: string;
  definition: string;
  usage: string | null;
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

function rowToEntry(row: GlossaryRow): GlossaryEntry {
  return {
    id: row.id,
    accountId: row.accountId,
    locale: row.locale,
    term: row.term,
    definition: row.definition,
    usage: row.usage,
    embedding: parseVector(row.embedding),
    embeddingModel: row.embeddingModel,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PrismaGlossaryRepository implements GlossaryRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * @method upsert
   * @description Writes one glossary entry, identified by its account, locale and term. The
   *   embedding is written apart, by `updateEmbedding`.
   * @param input - The values to store
   * @returns The stored glossary entry, its embedding left out (null) even when the row holds one, or `PERSISTENCE_ERROR` when the database refuses
   */
  async upsert(
    input: GlossaryEntryUpsertInput
  ): Promise<Result<GlossaryEntry, GlossaryRepositoryError>> {
    try {
      const saved = await this.prisma.glossary.upsert({
        where: {
          accountId_locale_term: {
            accountId: input.accountId,
            locale: input.locale,
            term: input.term,
          },
        },
        update: {
          definition: input.definition,
          usage: input.usage ?? null,
        },
        create: {
          accountId: input.accountId,
          locale: input.locale,
          term: input.term,
          definition: input.definition,
          usage: input.usage ?? null,
        },
        select: {
          id: true,
          accountId: true,
          locale: true,
          term: true,
          definition: true,
          usage: true,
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
   * @description Reads one glossary entry with its embedding.
   * @param id - The row's id
   * @returns The glossary entry, `NOT_FOUND`, or `PERSISTENCE_ERROR` when the database refuses
   */
  async findById(id: string): Promise<Result<GlossaryEntry, GlossaryRepositoryError>> {
    try {
      const rows = await this.prisma.$queryRaw<GlossaryRow[]>(Prisma.sql`
        SELECT id, "accountId", locale, term, definition, usage,
               embedding::text AS embedding,
               "embeddingModel", "createdAt", "updatedAt"
        FROM "Glossary"
        WHERE id = ${id}
        LIMIT 1
      `);
      const row = rows[0];
      if (!row) return err("NOT_FOUND");
      return ok(rowToEntry(row));
    } catch {
      return err("PERSISTENCE_ERROR");
    }
  }

  /**
   * @method delete
   * @description Deletes one glossary entry.
   * @param id - The row's id
   * @returns `ok` once deleted, `NOT_FOUND`, or `PERSISTENCE_ERROR` when the database refuses
   */
  async delete(id: string): Promise<Result<void, GlossaryRepositoryError>> {
    try {
      await this.prisma.glossary.delete({ where: { id } });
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
   * @description Reads every glossary entry of an account in one locale, with its embedding.
   * @param accountId - The account the rows belong to
   * @param locale - The locale of the rows
   * @returns The rows, or `PERSISTENCE_ERROR` when the database refuses
   */
  async listByAccountLocale(
    accountId: string,
    locale: string
  ): Promise<Result<GlossaryEntry[], GlossaryRepositoryError>> {
    try {
      const rows = await this.prisma.$queryRaw<GlossaryRow[]>(Prisma.sql`
        SELECT id, "accountId", locale, term, definition, usage,
               embedding::text AS embedding,
               "embeddingModel", "createdAt", "updatedAt"
        FROM "Glossary"
        WHERE "accountId" = ${accountId} AND locale = ${locale}
        ORDER BY term ASC
      `);
      return ok(rows.map(rowToEntry));
    } catch {
      return err("PERSISTENCE_ERROR");
    }
  }

  /**
   * @method updateEmbedding
   * @description Writes the embedding of one glossary entry of the account the context is bound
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
  ): Promise<Result<void, GlossaryRepositoryError>> {
    try {
      // Raw UPDATEs bypass the Prisma $extends tenant guard, so they MUST
      // carry an explicit accountId predicate against the bound
      // TenantContext (CWE-639). Layer 2 (RLS) covers UoW-wrapped callers,
      // but background callers without a tx still rely on this filter.
      const { accountId } = requireTenantContext();
      const vectorLiteral = pgvector.toSql(embedding) as string;
      const affected = await this.prisma.$executeRaw(Prisma.sql`
        UPDATE "Glossary"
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
