/**
 * @file businessMetrics.ts
 * @description Prometheus counters for business-critical SLO monitoring including post creation
 *              latency, publish success rates, and cache hit rates.
 * @layer infrastructure
 */
import client from "prom-client";

// ---------------------------------------------------------------------------
// Guard helper — prevents "Duplicated metrics in registry" when multiple test
// subprocesses share the same module cache under --test-concurrency > 1.
// ---------------------------------------------------------------------------

/**
 * Returns an existing Counter from the default registry, or creates a new one.
 * This is safe to call at module-evaluation time even in concurrent test
 * environments where the module may be evaluated more than once.
 */
function getOrCreateCounter(
  name: string,
  help: string,
  labelNames: readonly string[] = []
): client.Counter {
  const existing = client.register.getSingleMetric(name);
  if (existing) return existing as client.Counter;
  return new client.Counter({ name, help, labelNames });
}

// ---------------------------------------------------------------------------
// Post lifecycle counters
// ---------------------------------------------------------------------------

/**
 * Total posts created successfully.
 * Incremented after CreatePostUseCase.execute() succeeds and the aggregate
 * is persisted.
 * SLO: creation P99 < 1000ms.
 */
const postsCreatedTotal = getOrCreateCounter(
  "omnipost_posts_created_total",
  "Total number of posts successfully created"
);

/**
 * Total posts enqueued for publication (SCHEDULED status transition).
 * Incremented when a post is scheduled across one or more channels.
 * SLO: publish success rate > 99%.
 */
const postsPublishedTotal = getOrCreateCounter(
  "omnipost_posts_published_total",
  "Total number of posts successfully enqueued for publication"
);

/**
 * Total posts deleted (soft delete via DeletePostUseCase).
 * Incremented after successful soft-delete.
 */
const postsDeletedTotal = getOrCreateCounter(
  "omnipost_posts_deleted_total",
  "Total number of posts soft-deleted"
);

// ---------------------------------------------------------------------------
// Provider-level publish counters
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Cache layer counters (L1 vs L2)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Increment helpers
// ---------------------------------------------------------------------------

/**
 * @description Adds one to the `omnipost_posts_created_total` counter. Call it after a post is persisted.
 */
export function incrementPostCreated(): void {
  postsCreatedTotal.inc();
}

/**
 * @description Adds one to the `omnipost_posts_published_total` counter, which counts posts enqueued for
 *   publication. Call it when scheduling succeeds.
 */
export function incrementPostPublished(): void {
  postsPublishedTotal.inc();
}

/**
 * @description Adds one to the `omnipost_posts_deleted_total` counter. Call it after a post is soft-deleted.
 */
export function incrementPostDeleted(): void {
  postsDeletedTotal.inc();
}
