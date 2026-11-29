/**
 * @file publishHandler.ts
 * @description Core publish orchestrator that renders posts, executes provider publishing (single
 *              and threaded), records receipts, and coordinates with saga notifiers.
 * @layer infrastructure
 */
import type {
  RegisteredError,
  RenderedPost,
  Result,
  ThreadPlan,
  ThreadReceipt,
  PublishError,
  Thread,
} from "@shared/types";
import type { PublishReceipt } from "@ports/core";
import {
  CREDENTIAL_FAILURE_KINDS,
  classifyCredentialFailure,
  type CredentialFailureKind,
} from "./services/CredentialResolver.js";
import type {
  ContentMetrics,
  PublishInstrumentation,
  DatabaseInstrumentation,
  BusinessKPITracker,
} from "./telemetry/instrumentationTypes.js";

export type {
  ContentMetrics,
  PublishInstrumentation,
  DatabaseInstrumentation,
  BusinessKPITracker,
} from "./telemetry/instrumentationTypes.js";
export type {
  PublishRepo,
  PublishProvider,
  SagaNotifier,
  PublishHandlerDeps,
  PublishJobInput,
} from "./publishHandlerTypes.js";

import type {
  PublishRepo,
  PublishProvider,
  SagaNotifier,
  PublishHandlerDeps,
  PublishJobInput,
} from "./publishHandlerTypes.js";

/**
 * Outcome of resolving a publish job's tenant scope. The two failure shapes are
 * deliberately distinct: a vanished channel can never succeed on retry, while a
 * failed owner lookup is an infrastructure fault whose retry may well succeed.
 * Collapsing them (both into `"AUTH"`) reported database blips to operators as
 * credential failures.
 */
type JobTenantScope =
  | { outcome: "resolved"; accountId: string }
  | { outcome: "channel-missing" }
  | { outcome: "lookup-failed" };

/** Error identifiers the tenant-scope failures surface to the queue + audit log. */
const TENANT_SCOPE_ERRORS = {
  channelMissing: "CHANNEL_NOT_FOUND",
  lookupFailed: "TENANT_SCOPE_LOOKUP_FAILED",
} as const;

/**
 * What a job whose channel has no credentials in its tenant writes in its failure row and rejects
 * with: the auth identifier operators and the queue read for a channel whose connection is at
 * fault.
 */
const CREDENTIALS_NOT_FOUND_ERROR = "AUTH";

/** How one kind of failed credential lookup is counted. */
interface CredentialFailureTrail {
  /** The `error_type` label of the publish-error and errors-by-type counters. */
  readonly errorType: string;
  /** The `component` label of the errors-by-type counter. */
  readonly component: string;
  /** Whether a retry may pass: the `recoverable` label. */
  readonly recoverable: boolean;
  /** Whether the per-provider failure counter moves. */
  readonly countsAsProviderFailure: boolean;
}

/**
 * The counting of each kind of failed credential lookup. Every label is a constant of this table,
 * never a value of the job or of the failure, so each kind adds a closed set of series. An
 * unreadable envelope is an operator's fault that no retry passes; a lookup that named no tenant
 * is the job's own fault, which no retry passes either; a failed lookup is the database's, counted
 * as the tenant lookup's failure is. None of the three reached a provider, so none moves the
 * per-provider failure counter. Credentials that are not found count as an auth failure of the
 * channel, the per-provider counter included.
 */
const CREDENTIAL_FAILURE_TRAILS: Readonly<Record<CredentialFailureKind, CredentialFailureTrail>> = {
  [CREDENTIAL_FAILURE_KINDS.unreadable]: {
    errorType: "credentials_unreadable",
    component: "publisher",
    recoverable: false,
    countsAsProviderFailure: false,
  },
  [CREDENTIAL_FAILURE_KINDS.scopeMissing]: {
    errorType: "credentials_lookup_scope_missing",
    component: "publisher",
    recoverable: false,
    countsAsProviderFailure: false,
  },
  [CREDENTIAL_FAILURE_KINDS.lookupFailed]: {
    errorType: "credentials_lookup_failed",
    component: "database",
    recoverable: true,
    countsAsProviderFailure: false,
  },
  [CREDENTIAL_FAILURE_KINDS.notFound]: {
    errorType: "auth_error",
    component: "publisher",
    recoverable: true,
    countsAsProviderFailure: true,
  },
};

/** The job a failed credential lookup is recorded for, and the content it was publishing. */
interface CredentialFailureJob {
  postId: string;
  channelId: string;
  providerName: string;
  dedupeKey: string;
  correlationId: string;
  contentType: "single" | "thread";
}

/** The job a credential lookup is made for, with the tenant the lookup is confined to. */
interface CredentialLookupJob extends CredentialFailureJob {
  accountId: string;
}

/**
 * Core publishing orchestrator. Resolves the correct provider adapter from
 * the registry based on `job.data.provider`, defaulting to "x" when absent.
 */
export class PublishHandler {
  private readonly repo: PublishRepo;
  private readonly providerRegistry: Record<string, PublishProvider>;
  private readonly credentialResolver: PublishHandlerDeps["credentialResolver"];
  private readonly workerMetrics: PublishHandlerDeps["workerMetrics"];
  private readonly logger: PublishHandlerDeps["logger"];
  private readonly instrumentation: PublishInstrumentation;
  private readonly databaseInstrumentation: DatabaseInstrumentation;
  private readonly businessKPITracker: BusinessKPITracker;
  private readonly notifyRedis?: SagaNotifier;

  constructor(deps: PublishHandlerDeps) {
    this.repo = deps.repo;
    this.providerRegistry = deps.providerRegistry;
    this.credentialResolver = deps.credentialResolver;
    this.workerMetrics = deps.workerMetrics;
    this.logger = deps.logger;
    this.instrumentation = deps.instrumentation;
    this.databaseInstrumentation = deps.databaseInstrumentation;
    this.businessKPITracker = deps.businessKPITracker;
    if (deps.notifyRedis) {
      this.notifyRedis = deps.notifyRedis;
    }
  }

  /**
   * Resolve a provider adapter from the registry.
   * Throws if the provider name is unknown.
   */
  private resolveProvider(providerName: string): PublishProvider {
    const adapter = this.providerRegistry[providerName];
    if (!adapter) {
      const available = Object.keys(this.providerRegistry).join(", ");
      throw new Error(`Unknown provider: ${providerName}. Available: ${available}`);
    }
    return adapter;
  }

  /**
   * @method resolveJobAccountId
   * @description Determine the tenant scope for a publish job. Prefers the
   *              `accountId` in the job payload; for jobs enqueued before the
   *              payload carried it, falls back to the channel's owner
   *              (accountId column only, never decrypting). Emits the
   *              `publishJobAccountIdSource` counter on both paths and a WARN on
   *              the fallback, so the fallback's removal condition — no
   *              pre-deploy jobs left in the PUBLISH queue, delayed set included
   *              (scheduled posts can sit for days) — is observable rather than
   *              a guess.
   *              TODO(2026-07-28|platform-engineering): drop the fallback and make
   *              `payload.accountId` required once the counter reports no
   *              `source="fallback"` increments for a full scheduling horizon.
   * @param channelId - Channel the job publishes to.
   * @param payloadAccountId - Tenant carried in the job payload, if present.
   * @returns The resolved scope, or which of the two failure causes applied.
   */
  private async resolveJobAccountId(
    channelId: string,
    payloadAccountId: string | undefined
  ): Promise<JobTenantScope> {
    if (payloadAccountId !== undefined) {
      this.workerMetrics.metrics.publishJobAccountIdSource.inc({ source: "payload" });
      return { outcome: "resolved", accountId: payloadAccountId };
    }

    const owner = await this.repo.getChannelOwnerAccountId(channelId);
    if (!owner.ok) {
      return { outcome: "lookup-failed" };
    }
    if (owner.value === null) {
      return { outcome: "channel-missing" };
    }

    this.workerMetrics.metrics.publishJobAccountIdSource.inc({ source: "fallback" });
    this.logger.warn(
      { channelId },
      "Publish job carried no accountId; resolved the channel owner (deploy-compat fallback)"
    );
    return { outcome: "resolved", accountId: owner.value };
  }

  /**
   * @method recordTenantScopeFailure
   * @description Leave the same audit trail every other publish failure leaves
   *              when the job's tenant scope cannot be resolved: an ERR
   *              `publish_log` row plus a publish-error metric. This runs before
   *              the RUNNING log, so without it the post silently never
   *              publishes and the publish error-rate SLO never moves.
   * @param job - Identity of the job that could not be scoped.
   * @param failure - Which of the two causes applied.
   * @returns The error to throw so BullMQ applies its retry policy.
   */
  private async recordTenantScopeFailure(
    job: { postId: string; channelId: string; providerName: string; dedupeKey: string },
    failure: "channel-missing" | "lookup-failed"
  ): Promise<Error> {
    const { postId, channelId, providerName, dedupeKey } = job;
    const isMissingChannel = failure === "channel-missing";
    const errorCode = isMissingChannel
      ? TENANT_SCOPE_ERRORS.channelMissing
      : TENANT_SCOPE_ERRORS.lookupFailed;
    // A vanished channel is terminal; a failed lookup is an infrastructure
    // fault, so it is classified as recoverable and NEVER as an auth error.
    const errorType = isMissingChannel ? "channel_not_found" : "database_error";
    const correlationId = this.workerMetrics.generateCorrelationId(dedupeKey);

    try {
      await this.repo.logPublish({
        postId,
        provider: providerName,
        channelId,
        status: "ERR",
        payload: { error: errorCode, correlationId },
        dedupeKey,
      });

      this.workerMetrics.metrics.publishErr.inc({
        provider: providerName,
        content_type: "unknown",
        error_type: errorType,
        channel_id: channelId,
      });
      this.workerMetrics.recordError(
        isMissingChannel ? "publisher" : "database",
        errorType,
        !isMissingChannel
      );
      this.workerMetrics.recordPostPublishFailed();
      this.workerMetrics.recordProviderPublishFailure(providerName);
    } finally {
      this.workerMetrics.removeCorrelationId(dedupeKey);
    }

    return new Error(errorCode);
  }

  /**
   * @method recordCredentialFailure
   * @description Leave the trail of a failed credential lookup, the same on the single-post and
   *              the thread path: an ERR `publish_log` row that names the failure's code, with
   *              the key version of an unreadable envelope, the publish-error metrics of its
   *              kind and the post-failed counter. The row holds a code, a version and the
   *              correlation id, never a key, a plaintext or an envelope column.
   * @param job - Identity of the job, its correlation id and the content type it published.
   * @param failure - The registered error the resolver answered.
   * @returns The error to throw: the registered error itself, whose message is the registry's
   *          sentence, or `AUTH` when the tenant holds no credentials for the channel.
   */
  private async recordCredentialFailure(
    job: CredentialFailureJob,
    failure: RegisteredError
  ): Promise<Error> {
    const { postId, channelId, providerName, dedupeKey, correlationId, contentType } = job;
    const kind = classifyCredentialFailure(failure);
    const trail = CREDENTIAL_FAILURE_TRAILS[kind];
    const isNotFound = kind === CREDENTIAL_FAILURE_KINDS.notFound;
    const keyVersion =
      kind === CREDENTIAL_FAILURE_KINDS.unreadable ? failure.params?.["keyVersion"] : undefined;

    await this.databaseInstrumentation.instrumentQuery("insert", "publish_log", async () =>
      this.repo.logPublish({
        postId,
        provider: providerName,
        channelId,
        status: "ERR",
        payload: {
          error: isNotFound ? CREDENTIALS_NOT_FOUND_ERROR : failure.code,
          ...(typeof keyVersion === "number" && { keyVersion }),
          correlationId,
        },
        dedupeKey,
      })
    );
    this.workerMetrics.metrics.publishErr.inc({
      provider: providerName,
      content_type: contentType,
      error_type: trail.errorType,
      channel_id: channelId,
    });
    this.workerMetrics.recordError(trail.component, trail.errorType, trail.recoverable);
    this.workerMetrics.recordPostPublishFailed();
    if (trail.countsAsProviderFailure) {
      this.workerMetrics.recordProviderPublishFailure(providerName);
    }

    return isNotFound ? new Error(CREDENTIALS_NOT_FOUND_ERROR) : failure;
  }

  /**
   * @method resolvePublishCredentials
   * @description Resolve the channel's credentials for one publish attempt, on the single-post
   *              and the thread path alike. A failed lookup leaves its trail through
   *              `recordCredentialFailure`, ends the timers the calling path started, even when
   *              the trail cannot be written, and rejects, so the path never reaches its provider.
   * @param job - Identity of the job, its tenant, its correlation id and the content it publishes.
   * @param endStartedTimers - Ends the timers the calling path started before the lookup.
   * @returns The channel's plaintext credentials.
   */
  private async resolvePublishCredentials(
    job: CredentialLookupJob,
    endStartedTimers: () => void
  ): Promise<unknown> {
    const credentialResult = await this.credentialResolver.resolve(job.channelId, job.accountId);
    if (credentialResult.ok) {
      return credentialResult.value;
    }
    try {
      throw await this.recordCredentialFailure(job, credentialResult.error);
    } finally {
      endStartedTimers();
    }
  }

  /**
   * Notify the saga orchestrator of a job outcome via Redis pub/sub.
   * Best-effort -- failures are logged but do not fail the job.
   */
  private async notifySaga(
    sagaId: string,
    event: {
      type: string;
      data: Record<string, unknown>;
    }
  ): Promise<void> {
    if (!this.notifyRedis) return;

    try {
      await this.notifyRedis.publish(
        "saga:events",
        JSON.stringify({
          type: event.type,
          data: event.data,
          metadata: { sagaId },
        })
      );
    } catch {
      this.logger.warn({ sagaId }, "Failed to notify saga of job completion");
    }
  }

  /**
   * @method publishSinglePost
   * @description Publish a single rendered post through a provider adapter,
   *              logging the outcome, updating metrics, and optionally notifying
   *              the saga orchestrator.
   * @param postId - Aggregate identifier of the post being published.
   * @param channelId - Destination channel.
   * @param dedupeKey - Stable key used for idempotency and correlation tracking.
   * @param rendered - Provider-rendered post payload.
   * @param providerName - Provider key matching the registry entry.
   * @param provider - Resolved provider adapter implementation.
   * @param accountId - Tenant scope for the credential lookup.
   * @param sagaId - Optional saga identifier for orchestration callbacks.
   * @returns The provider's publish receipt.
   */
  async publishSinglePost(
    postId: string,
    channelId: string,
    dedupeKey: string,
    rendered: RenderedPost,
    providerName: string,
    provider: PublishProvider,
    accountId: string,
    sagaId?: string
  ): Promise<PublishReceipt> {
    return (await this.instrumentation.instrumentPublishing(
      "publish_single_post",
      providerName,
      channelId,
      "single",
      async (span) => {
        const correlationId = this.workerMetrics.generateCorrelationId(dedupeKey);
        const endTimer = this.workerMetrics.metrics.publishDuration.startTimer({
          provider: providerName,
          content_type: "single",
        });

        span.setAttributes({
          "social.post_id": postId,
          "social.channel_id": channelId,
          "social.dedupe_key": dedupeKey,
          "social.provider": providerName,
          "correlation.id": correlationId,
        });

        const providerTimer = this.workerMetrics.metrics.providerRequestDuration.startTimer({
          provider: providerName,
          operation: "publish",
          status: "pending",
        });

        try {
          const credentials = await this.resolvePublishCredentials(
            {
              postId,
              channelId,
              accountId,
              providerName,
              dedupeKey,
              correlationId,
              contentType: "single",
            },
            () => {
              providerTimer({ status: "error" });
              endTimer();
            }
          );

          const res = (await this.instrumentation.instrumentProviderAPI(
            providerName,
            "publish",
            "POST",
            async (apiSpan) => {
              apiSpan.setAttributes({
                "social.post_id": postId,
                "social.channel_id": channelId,
              });
              return await provider.publish(
                {
                  channelId,
                  post: rendered,
                  dedupeKey,
                },
                credentials
              );
            }
          )) as Result<PublishReceipt, PublishError>;

          if (!res.ok) {
            providerTimer({ status: "error" });

            await this.databaseInstrumentation.instrumentQuery(
              "insert",
              "publish_log",
              async () => {
                return await this.repo.logPublish({
                  postId,
                  provider: providerName,
                  channelId,
                  status: "ERR",
                  payload: { error: res.error, correlationId },
                  dedupeKey,
                });
              }
            );

            const contentMetrics: ContentMetrics = {
              postId,
              provider: providerName,
              contentType: "single",
              publishTime: new Date(),
              success: false,
              error: String(res.error),
            };
            this.businessKPITracker.trackContentPublication(contentMetrics);

            this.workerMetrics.metrics.publishErr.inc({
              provider: providerName,
              content_type: "single",
              error_type: "provider_error",
              channel_id: channelId,
            });
            this.workerMetrics.recordError("publisher", "provider_error", true);
            this.workerMetrics.recordPostPublishFailed();
            this.workerMetrics.recordProviderPublishFailure(providerName);

            if (sagaId) {
              await this.notifySaga(sagaId, {
                type: "publish.job.failed",
                data: { postId, channelId, provider: providerName },
              });
            }

            endTimer();
            throw new Error(String(res.error));
          }

          providerTimer({ status: "success" });

          await this.databaseInstrumentation.instrumentQuery("insert", "publish_log", async () => {
            return await this.repo.logPublish({
              postId,
              provider: providerName,
              channelId,
              status: "OK",
              payload: { ...res.value, correlationId },
              dedupeKey,
            });
          });

          const contentMetrics: ContentMetrics = {
            postId,
            provider: providerName,
            contentType: "single",
            publishTime: new Date(),
            success: true,
          };
          this.businessKPITracker.trackContentPublication(contentMetrics);

          this.workerMetrics.metrics.publishOk.inc({
            provider: providerName,
            content_type: "single",
            channel_id: channelId,
          });
          this.workerMetrics.recordPostPublished();
          this.workerMetrics.recordProviderPublishSuccess(providerName);

          if (sagaId) {
            await this.notifySaga(sagaId, {
              type: "publish.job.completed",
              data: { postId, channelId, provider: providerName },
            });
          }

          this.logger.info(
            { postId, channelId, provider: providerName, receipt: res.value, correlationId },
            "Published single post"
          );
          endTimer();

          return res.value;
        } finally {
          this.workerMetrics.removeCorrelationId(dedupeKey);
        }
      },
      {
        post_id: postId,
        channel_id: channelId,
        dedupe_key: dedupeKey,
      }
    )) as PublishReceipt;
  }

  /**
   * @method publishThreadPost
   * @description Publish a thread (multi-tweet) post: create the thread + tweet
   *              records, invoke the provider's `publishThread`, update tweet
   *              statuses with provider IDs, log the receipt, and emit thread
   *              metrics. Returns void when the thread is already fully
   *              published (idempotent re-entry).
   * @param postId - Aggregate identifier of the post being threaded.
   * @param channelId - Destination channel.
   * @param dedupeKey - Stable key used for idempotency and correlation tracking.
   * @param threadPlan - Strategy + ordered tweet fragments to publish.
   * @param providerName - Provider key matching the registry entry.
   * @param provider - Resolved provider adapter (must implement `publishThread`).
   * @param accountId - Tenant scope for the credential lookup.
   * @param sagaId - Optional saga identifier for orchestration callbacks.
   * @returns The thread receipt, or void if the thread was already complete.
   */
  async publishThreadPost(
    postId: string,
    channelId: string,
    dedupeKey: string,
    threadPlan: ThreadPlan,
    providerName: string,
    provider: PublishProvider,
    accountId: string,
    sagaId?: string
  ): Promise<ThreadReceipt | void> {
    const correlationId = this.workerMetrics.generateCorrelationId(dedupeKey);
    const endTimer = this.workerMetrics.metrics.publishDuration.startTimer({
      provider: providerName,
      content_type: "thread",
    });
    const threadEndTimer = this.workerMetrics.recordThreadStart(providerName);
    const tweetCount = threadPlan.tweets.length;
    const tweetCountRange = this.workerMetrics.getTweetCountRange(tweetCount);

    // Track thread creation
    this.workerMetrics.metrics.threadCreated.inc({
      strategy: threadPlan.strategy,
      provider: providerName,
    });
    this.workerMetrics.metrics.threadTweetCount.observe(tweetCount);

    // First, create the thread record in database
    const threadResult = await this.repo.createThread({
      postId,
      strategy: threadPlan.strategy,
    });

    if (!threadResult.ok) {
      if (threadResult.error === "THREAD_EXISTS") {
        this.logger.info({ postId, correlationId }, "Thread already exists, checking completion");
        const existingThread = await this.repo.getThreadByPostId(postId);
        if (existingThread.ok && existingThread.value) {
          const tweets = await this.repo.getTweetsByThread(existingThread.value.id);
          if (tweets.ok && tweets.value.length === threadPlan.tweets.length) {
            const allPublished = tweets.value.every((tweet) => tweet.status === "PUBLISHED");
            if (allPublished) {
              this.logger.info({ postId, correlationId }, "Thread already fully published");
              this.workerMetrics.metrics.threadPublished.inc({
                strategy: threadPlan.strategy,
                provider: providerName,
                tweet_count: tweetCount.toString(),
              });
              threadEndTimer();
              endTimer();
              return;
            }
          }
        }
      } else {
        this.workerMetrics.metrics.threadErrors.inc({
          phase: "creation",
          error_type: "thread_creation_failed",
          provider: providerName,
        });
        this.workerMetrics.recordError("thread", "creation_failed", false);
        throw new Error(`Failed to create thread: ${threadResult.error}`);
      }
    }

    let thread: Thread;
    if (threadResult.ok) {
      thread = threadResult.value;
    } else {
      const existingThreadResult = await this.repo.getThreadByPostId(postId);
      if (!existingThreadResult.ok || !existingThreadResult.value) {
        throw new Error(`Unable to get thread for post ${postId}`);
      }
      thread = existingThreadResult.value;
    }

    // Create tweet records for each fragment
    for (const tweetFragment of threadPlan.tweets) {
      const dbTimer = this.workerMetrics.metrics.dbOperationDuration.startTimer({
        operation: "create_tweet",
        result: "pending",
      });

      try {
        const tweetResult = await this.repo.createTweet({
          threadId: thread.id,
          sequenceNumber: tweetFragment.sequence,
          content: tweetFragment.text,
          media: tweetFragment.media || [],
        });

        if (!tweetResult.ok && tweetResult.error !== "SEQUENCE_EXISTS") {
          dbTimer({ result: "error" });
          this.workerMetrics.metrics.threadErrors.inc({
            phase: "tweet_creation",
            error_type: "db_error",
            provider: providerName,
          });
          this.workerMetrics.recordError("database", "tweet_creation_failed", true);
          throw new Error(`Failed to create tweet ${tweetFragment.sequence}: ${tweetResult.error}`);
        }
        dbTimer({ result: "success" });
      } catch (e) {
        dbTimer({ result: "error" });
        throw e;
      }
    }

    // Now publish the thread using provider
    const providerTimer = this.workerMetrics.metrics.providerRequestDuration.startTimer({
      provider: providerName,
      operation: "publish_thread",
      status: "pending",
    });

    if (!provider.publishThread) {
      throw new Error(`Provider "${providerName}" does not support thread publishing`);
    }

    const credentials = await this.resolvePublishCredentials(
      {
        postId,
        channelId,
        accountId,
        providerName,
        dedupeKey,
        correlationId,
        contentType: "thread",
      },
      () => {
        providerTimer({ status: "error" });
        threadEndTimer();
        endTimer();
      }
    );

    const publishResult = await provider.publishThread(
      {
        threadPlan,
        channelId,
        dedupeKey,
      },
      credentials
    );

    if (!publishResult.ok) {
      providerTimer({ status: "error" });
      await this.repo.logPublish({
        postId,
        provider: providerName,
        channelId,
        status: "ERR",
        payload: {
          error: publishResult.error,
          threadId: thread.id,
          correlationId,
        },
        dedupeKey,
      });
      this.workerMetrics.metrics.publishErr.inc({
        provider: providerName,
        content_type: "thread",
        error_type: "provider_error",
        channel_id: channelId,
      });
      this.workerMetrics.metrics.threadErrors.inc({
        phase: "publishing",
        error_type: "provider_error",
        provider: providerName,
      });
      this.workerMetrics.recordError("publisher", "thread_publish_failed", true);
      this.workerMetrics.recordPostPublishFailed();
      this.workerMetrics.recordProviderPublishFailure(providerName);

      if (sagaId) {
        await this.notifySaga(sagaId, {
          type: "publish.job.failed",
          data: { postId, channelId, provider: providerName, threadId: thread.id },
        });
      }

      threadEndTimer();
      endTimer();
      throw new Error(String(publishResult.error));
    }

    providerTimer({ status: "success" });

    // Update tweet records with provider's tweet IDs and published status
    for (const publishedTweet of publishResult.value.tweets) {
      const dbTimer = this.workerMetrics.metrics.dbOperationDuration.startTimer({
        operation: "update_tweet",
        result: "pending",
      });

      try {
        const tweets = await this.repo.getTweetsByThread(thread.id);
        if (tweets.ok) {
          const tweet = tweets.value.find((t) => t.sequenceNumber === publishedTweet.sequence);
          if (tweet) {
            await this.repo.updateTweet(tweet.id, {
              tweetId: publishedTweet.providerTweetId,
              status: "PUBLISHED",
              publishedAt: publishedTweet.publishedAt,
            });
          }
        }
        dbTimer({ result: "success" });
      } catch (e) {
        dbTimer({ result: "error" });
        this.workerMetrics.recordError("database", "tweet_update_failed", true);
        throw e;
      }
    }

    await this.repo.logPublish({
      postId,
      provider: providerName,
      channelId,
      status: "OK",
      payload: { ...publishResult.value, correlationId },
      dedupeKey,
    });

    // Record successful thread metrics
    this.workerMetrics.metrics.publishOk.inc({
      provider: providerName,
      content_type: "thread",
      channel_id: channelId,
    });
    this.workerMetrics.recordPostPublished();
    this.workerMetrics.recordProviderPublishSuccess(providerName);
    this.workerMetrics.metrics.threadPublished.inc({
      strategy: threadPlan.strategy,
      provider: providerName,
      tweet_count: tweetCount.toString(),
    });
    this.workerMetrics.metrics.threadDuration.observe(
      { strategy: threadPlan.strategy, tweet_count_range: tweetCountRange },
      Date.now()
    );

    if (sagaId) {
      await this.notifySaga(sagaId, {
        type: "publish.job.completed",
        data: {
          postId,
          channelId,
          provider: providerName,
          threadId: thread.id,
          totalTweets: publishResult.value.totalTweets,
        },
      });
    }

    this.logger.info(
      {
        postId,
        channelId,
        provider: providerName,
        threadId: thread.id,
        totalTweets: publishResult.value.totalTweets,
        correlationId,
        strategy: threadPlan.strategy,
      },
      "Published thread"
    );

    threadEndTimer();
    endTimer();
    this.workerMetrics.removeCorrelationId(dedupeKey);

    return publishResult.value;
  }

  /**
   * @method handleJob
   * @description Entry point for a BullMQ publish job. Resolves the provider,
   *              short-circuits on prior OK logs (idempotency), loads + renders
   *              the post, and dispatches to single or thread publishing.
   *              Rethrows on failure so BullMQ applies its retry policy.
   * @param job - Job payload from BullMQ with post/channel/provider hints.
   */
  async handleJob(job: PublishJobInput): Promise<void> {
    const finishJob = this.workerMetrics.recordJobStart();
    const { postId, channelId } = job.payload;
    const providerName = job.payload.provider || "x";
    const sagaId = job.payload.sagaId;
    const dedupeKey = job.dedupeKey ?? `${postId}:${channelId}`;

    try {
      // Resolve the provider adapter from the registry
      const provider = this.resolveProvider(providerName);

      // Idempotency: skip if already OK for this dedupeKey
      const existing = await this.repo.getLogByDedupeKey(dedupeKey);
      if (existing.ok && existing.value && existing.value.status === "OK") {
        this.logger.info({ dedupeKey, provider: providerName }, "Skip publish (already OK)");
        this.workerMetrics.metrics.jobsSkipped.inc();
        finishJob();
        return;
      }

      const dbTimer = this.workerMetrics.metrics.dbOperationDuration.startTimer({
        operation: "get_post",
        result: "pending",
      });
      const post = await this.repo.getPostById(postId);
      if (!post.ok) {
        if (post.error === "SOFT_DELETED") {
          // Deletion liveness gate. The repo saw the row and classified its
          // chain (post → project → account) as soft-deleted. Adjudicated as a
          // TERMINAL no-op, not an error: throwing would hand the job to
          // BullMQ's retry policy, and a retry that lands after the entity is
          // restored would publish content the tenant deleted — restoring must
          // never republish as a queue side effect. The read itself succeeded.
          dbTimer({ result: "success" });
          this.logger.info(
            { postId, channelId, provider: providerName, dedupeKey, reason: "SOFT_DELETED" },
            "Skip publish (post, project, or account soft-deleted)"
          );
          this.workerMetrics.metrics.jobsSkipped.inc();
          finishJob();
          return;
        }
        dbTimer({ result: "error" });
        this.workerMetrics.recordError("database", "post_not_found", false);
        throw new Error(`Post not found or repo unavailable: ${post.error}`);
      }
      dbTimer({ result: "success" });

      // Use provider's render method to get thread-aware content
      const renderTimer = this.workerMetrics.metrics.renderDuration.startTimer({
        provider: providerName,
        content_type: "unknown",
      });
      const rendered = provider.render(post.value);
      if (!rendered.ok) {
        renderTimer();
        this.workerMetrics.recordError("renderer", "render_failed", true);
        throw new Error(`Render error: ${rendered.error}`);
      }
      renderTimer({ content_type: rendered.value.type });

      // Resolve the tenant scope for this job once. Post-deploy jobs carry it in
      // the payload; jobs enqueued earlier fall back to the channel's owner.
      const tenantScope = await this.resolveJobAccountId(channelId, job.payload.accountId);
      if (tenantScope.outcome !== "resolved") {
        throw await this.recordTenantScopeFailure(
          { postId, channelId, providerName, dedupeKey },
          tenantScope.outcome
        );
      }
      const accountId = tenantScope.accountId;

      // Log RUNNING with correlation tracking
      const correlationId = this.workerMetrics.generateCorrelationId(dedupeKey);
      await this.repo.logPublish({
        postId,
        provider: providerName,
        channelId,
        status: "RUNNING",
        payload: {
          contentType: rendered.value.type,
          needsThreading: rendered.value.type === "thread",
          correlationId,
        },
        dedupeKey,
      });

      // Handle based on content type
      if (rendered.value.type === "thread") {
        const threadPlan = rendered.value.content as ThreadPlan;
        await this.publishThreadPost(
          postId,
          channelId,
          dedupeKey,
          threadPlan,
          providerName,
          provider,
          accountId,
          sagaId
        );
      } else {
        const singleContent = rendered.value.content as RenderedPost;
        await this.publishSinglePost(
          postId,
          channelId,
          dedupeKey,
          singleContent,
          providerName,
          provider,
          accountId,
          sagaId
        );
      }

      // Record successful job completion
      this.workerMetrics.metrics.jobsCompleted.inc({
        content_type: rendered.value.type,
      });
      finishJob();
    } catch (e) {
      this.workerMetrics.metrics.jobsFailed.inc({
        error_category: "processing_error",
      });
      this.workerMetrics.recordError("worker", "job_failed", true);
      this.logger.error(
        { err: e, dedupeKey, provider: providerName, channelId },
        "Worker job error"
      );

      // Best-effort saga notification on unhandled errors
      if (sagaId) {
        await this.notifySaga(sagaId, {
          type: "publish.job.failed",
          data: {
            postId,
            channelId,
            provider: providerName,
            error: e instanceof Error ? e.message : "Unknown error",
          },
        });
      }

      finishJob();
      // Re-throw so BullMQ marks the job failed and the queue's retry
      // policy takes effect. Swallowing here would let every publish
      // failure look like a success to the queue layer.
      throw e;
    }
  }
}
