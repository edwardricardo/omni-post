/**
 * @file mentionIngestMetrics.ts
 * @description Prometheus counters for the mention-ingest worker. Unlike the
 *              publish worker, mention ingest has no injected registry (it is a
 *              standalone BullMQ worker with no composition-root handle), so
 *              these register on prom-client's default registry — which
 *              `bootstrap.ts` merges into the unified `/metrics` endpoint
 *              alongside the publish worker's own registry.
 * @layer infrastructure
 */
import client from "prom-client";

/** Why a mention job could not turn its `channelId` into a usable adapter. */
export const MENTION_CHANNEL_UNRESOLVED_REASONS = {
  /** The tenant-scoped lookup matched no row: wrong tenant, or channel deleted. */
  notFoundInScope: "not_found_in_scope",
  /** The channel resolved but its provider has no ingest adapter. */
  noAdapter: "no_adapter",
  /** The job payload carried no usable tenant scope — malformed, never retryable. */
  invalidScope: "invalid_scope",
} as const;

/**
 * Counts mention jobs that ended without ingesting anything because the channel
 * could not be resolved. The job SUCCEEDS in all these cases (nothing retries,
 * nothing alerts), so without this counter a systematic scope mismatch is
 * indistinguishable from normal churn of deleted channels.
 */
export const mentionChannelUnresolved = new client.Counter({
  name: "worker_mention_channel_unresolved_total",
  help: "Mention jobs skipped because the channel could not be resolved, by reason",
  labelNames: ["reason"],
});

/** Why a mention job failed to obtain its channel's credentials without marking the channel. */
export const MENTION_CREDENTIALS_FAILED_REASONS = {
  /** The stored envelope does not decrypt with the keys the workers hold: an operator's fault. */
  unreadable: "unreadable",
  /** The lookup named no tenant: the job is malformed, and no retry passes. */
  invalidScope: "invalid_scope",
  /** The lookup itself failed, or answered a code the job does not know: a retry may pass. */
  lookupFailed: "lookup_failed",
} as const;

export type MentionCredentialsFailedReason =
  (typeof MENTION_CREDENTIALS_FAILED_REASONS)[keyof typeof MENTION_CREDENTIALS_FAILED_REASONS];

/**
 * Counts mention jobs that failed because the channel's credentials could not be read. No reason
 * marks the channel for reconnection, so no Member is told to act, and the job fails without
 * ingesting: this counter is what shows an operator that the mentions of a channel have stopped.
 * Credentials that are not found are not counted here; they mark the channel instead.
 */
export const mentionCredentialsFailed = new client.Counter({
  name: "worker_mention_credentials_failed_total",
  help: "Mention jobs failed because the channel's stored credentials could not be read, by reason",
  labelNames: ["reason"],
});
