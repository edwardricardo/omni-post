/**
 * @file PostRepository.ts
 * @description Prisma-backed repository for Post entities — the get-by-id read, scoped to the tenant
 *              that owns the post.
 * @layer infrastructure
 */
import { ok, err, type Result, type CanonicalPost } from "@shared/types";
import type { PrismaClient } from "@infra/prisma";
import { contentLocaleFromStorage } from "@core/domain/index.js";
import { createLogger } from "@observability/logger";
import { readUnderTenant } from "./tenantScope.js";

const logger = createLogger("adapter:db-prisma:post");

/** The PostContent columns a CanonicalPost is read from. */
interface StoredContent {
  id: string;
  locale: string;
  title: string | null;
  summary: string | null;
  body: string;
  tags: string[];
}

/**
 * @function canonicalContent
 * @description Reads the content half of a CanonicalPost from its PostContent row. A stored locale
 *   outside CONTENT_LOCALES throws the InvalidValueError that names the row and the value, which
 *   the caller's catch logs before answering DATABASE_ERROR.
 * @param content - The PostContent row.
 * @returns The post's locale, title, summary, body and tags.
 */
function canonicalContent(
  content: StoredContent
): Pick<CanonicalPost, "locale" | "title" | "summary" | "body" | "tags"> {
  const locale = contentLocaleFromStorage(content.locale, `PostContent ${content.id}`);
  if (!locale.ok) throw locale.error;
  return {
    locale: locale.value,
    ...(content.title ? { title: content.title } : {}),
    ...(content.summary ? { summary: content.summary } : {}),
    body: content.body,
    tags: content.tags,
  };
}

/**
 * @function createPostRepository
 * @description Builds the post repository over an injected Prisma client: posts read by id.
 * @param prisma - The Prisma client.
 * @returns The post repository's operations.
 */
export function createPostRepository(prisma: PrismaClient) {
  return {
    async getPostById(
      id: string,
      accountId: string
    ): Promise<Result<CanonicalPost, "NOT_FOUND" | "SOFT_DELETED" | "DATABASE_ERROR">> {
      try {
        // The post and its project are read in one transaction bound to the caller's tenant:
        // `Post`, `PostContent`, `PostMedia` and `Project` all carry a `tenant_isolation` policy.
        const chain = await readUnderTenant(prisma, accountId, "getPostById", async (tx) => {
          // DELIBERATE soft-delete-sweep exception: this read must SEE soft-deleted
          // rows. The publish worker needs "SOFT_DELETED" (terminal no-op — retrying
          // would republish on a later restore) to be distinguishable from
          // "NOT_FOUND" (absent row), and a `deletedAt: null` where-filter would
          // collapse both into null. Liveness of the WHOLE chain
          // (post → project → account) is classified below instead.
          const post = await tx.post.findUnique({
            where: { id, accountId },
            include: {
              contents: {
                orderBy: [{ revision: "desc" }, { updatedAt: "desc" }],
                take: 1,
              },
              media: true,
            },
          });
          if (!post) return null;

          // DELIBERATE soft-delete-sweep exception: this read is a two-column projection whose
          // ONLY consumer is the liveness classification below, so the `deletedAt` values are the
          // classifier's input rather than a filter's predicate.
          const parent = await tx.project.findUnique({
            where: { id: post.projectId, accountId },
            select: { deletedAt: true, account: { select: { deletedAt: true } } },
          });
          return { post, parent };
        });

        if (!chain) {
          return err("NOT_FOUND");
        }
        const { post, parent } = chain;

        // A post whose project cannot be resolved at all is not a live chain either.
        if (!parent) {
          return err("SOFT_DELETED");
        }

        // The chain is live only when every link is.
        const chainIsLive =
          post.deletedAt === null && parent.deletedAt === null && parent.account.deletedAt === null;
        if (!chainIsLive) {
          return err("SOFT_DELETED");
        }

        if (post.contents.length === 0) {
          return err("NOT_FOUND");
        }

        const content = post.contents[0]!; // Safe because we checked length above
        const canonical: CanonicalPost = {
          id: post.id,
          projectId: post.projectId,
          ...canonicalContent(content),
          media: post.media.map((m) => ({
            id: m.id,
            type: m.type as "image" | "video" | "gif",
            url: m.url,
            ...(m.width ? { w: m.width } : {}),
            ...(m.height ? { h: m.height } : {}),
            ...(m.durationMs ? { durationMs: m.durationMs } : {}),
            ...(m.alt ? { alt: m.alt } : {}),
          })),
          ...(post.scheduledAt ? { scheduledAt: post.scheduledAt } : {}),
        };

        return ok(canonical);
      } catch (error) {
        logger.error({ err: error }, "getPostById error");
        return err("DATABASE_ERROR");
      }
    },
  };
}
