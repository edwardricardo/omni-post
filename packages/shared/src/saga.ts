/**
 * @file saga.ts
 * @description Canon-aligned Saga pattern (Richardson microservices.io + Azure
 *              Architecture Center). Steps are classified as compensable / pivot
 *              / retryable. The pivot step is the point of no return: pre-pivot
 *              steps MUST implement compensate(); post-pivot steps MUST be
 *              idempotent and rely on forward-recovery only. Definition-time
 *              shape is enforced by the SagaStep discriminated union and by the
 *              `defineSaga()` factory which requires explicit preCommit/pivot/
 *              postCommit segments — any saga that compiles is canon-by-construction.
 * @layer domain
 */

import { z } from "zod";
import { EventStoreEvent } from "./events.js";
import { ok, err, type Result } from "./types.js";
import { Command, POST_COMMANDS } from "./cqrs.js";

// ============================================================================
// Saga state
// ============================================================================

/**
 * Saga lifecycle states. Sagas MUST eventually reach one of the three terminal
 * states (COMPLETED / FAILED / COMPENSATED) — infinite RUNNING is a canon
 * violation enforced by the timeout checker in SagaManagerLifecycle.
 */
export type SagaStatus =
  "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "COMPENSATING" | "COMPENSATED";

/**
 * Outcome of a single step execution or compensation.
 *
 * THREE states, because a step has three answers: it succeeded, it failed, or
 * it has not finished yet. A boolean models two, so a step that was still
 * waiting on external work reported it with the same value it uses for a
 * failure — and every consumer had to guess which meaning a falsy value
 * carried. The publish wait step guessed wrong on the engine's behalf: each
 * sibling channel's completion event spent one retry on a step that had not
 * failed, and a four-channel publish reached FAILED with every channel
 * published.
 *
 * The discriminator is `outcome`, so the compiler decides which fields exist:
 * a cause belongs only to `failed`, a reason only to `waiting`, and adding a
 * fourth state later is a compile-time obligation on every consumer rather
 * than a silent fall-through into the failure branch.
 *
 * **AUTHORING RULE — how a step CHOOSES between `waiting` and `failed`:**
 *
 *   `waiting` means the step BECOMES DECIDABLE BY ASKING AGAIN: nothing about
 *   it is wrong, external work simply has not finished. It costs NO retry
 *   budget, records no error on the saga and writes no audit event, so it is
 *   bounded only by the saga's timeout horizon — the engine re-asks on its poll
 *   cadence (`waitPollMs`, default 30 s) and on any event that advances the
 *   saga.
 *
 *   `failed` means the step CANNOT become decidable by asking again as things
 *   stand: a job that ended in error, data that was never recorded, a
 *   dependency that could not be read. It spends one retry, and when the budget
 *   runs out the saga compensates (pre-pivot) or fails (pivot and after).
 *
 *   "I could not observe the outside world" is therefore `failed`, never
 *   `waiting`: an unreadable dependency is not evidence that work is still in
 *   progress, and reporting it as waiting makes an outage byte-identical to
 *   healthy in-flight work.
 *
 * Compensations use the same contract, so a rollback that has not finished is
 * never recorded as one that failed. The walk treats a `waiting` compensation
 * as UNFINISHED — the row stays `COMPENSATING` for a resume, an operator
 * re-drive or the liveness horizon — never as a rollback that succeeded.
 */
export type SagaStepResult =
  | { outcome: "succeeded"; data?: unknown; compensationData?: unknown }
  | { outcome: "failed"; error: string; compensationData?: unknown }
  | { outcome: "waiting"; reason: string };

/**
 * Mutable saga context passed to every step. `stepData` carries cross-step
 * communication; `metadata` carries immutable saga inputs (mode, postData,
 * priority, etc.).
 */
export interface SagaContext {
  sagaId: string;
  correlationId: string;
  userId?: string;
  /**
   * Account that owns the saga. This is the tenant scope the engine persists
   * and rehydrates for detached work; `userId` stays the audit identity and is
   * never a substitute for it.
   */
  accountId?: string;
  metadata: Record<string, unknown>;
  stepData: Record<string, unknown>;
  events: EventStoreEvent[];
}

// ============================================================================
// Step classification
// ============================================================================

/**
 * Step classes:
 *
 * - "compensable" — pre-pivot step. MUST implement compensate(). Idempotent.
 *   On saga failure pre-pivot, compensable steps are walked in reverse order
 *   and their compensate() methods are invoked.
 *
 * - "pivot" — point of no return. NO compensate. If retries are exhausted,
 *   the saga transitions to FAILED but no rollback is attempted: the
 *   pivot's external side-effects (e.g., enqueued provider jobs that may
 *   already have published) cannot be canonically undone.
 *
 * - "retryable" — post-pivot step. NO compensate. Forward-recovery only.
 *   Idempotent by construction; retried until success or terminal failure.
 */
export type StepClass = "compensable" | "pivot" | "retryable";

// ============================================================================
// Countermeasures
// ============================================================================

/**
 * Semantic lock — application-level lock that prevents two concurrent sagas
 * from operating on the same aggregate. The acquireKey() defines the lock
 * scope (e.g., `post-publishing:${postId}`); the saga manager enforces that
 * no second saga may start while a lock is held. Released on saga terminal
 * state.
 */
export interface SemanticLock {
  acquireKey(ctx: SagaContext): string;
  ttlMs?: number;
}

/**
 * Reread check — confirms the aggregate state has not changed in a way that
 * invalidates the saga's plan. Returns { stillValid: false } when the pre-
 * conditions are no longer met; the saga then aborts the step (and may
 * compensate if pre-pivot).
 */
export interface RereadCheck {
  rereadBeforeUpdate(ctx: SagaContext): Promise<{ stillValid: boolean; reason?: string }>;
}

/**
 * Version check — Optimistic Concurrency Control via aggregate version.
 * Returns the version the saga step expects; the use case rejects the write
 * with a conflict error if the actual aggregate version differs (lost-update
 * prevention).
 */
export interface VersionCheck {
  expectedVersion(ctx: SagaContext): number | undefined;
}

/**
 * Optional countermeasures attached to a step. Activation order in
 * SagaManagerExecution: semanticLock → rereadCheck → versionCheck → execute.
 */
export interface StepCountermeasures {
  semanticLock?: SemanticLock;
  rereadCheck?: RereadCheck;
  versionCheck?: VersionCheck;
}

// ============================================================================
// SagaStep — discriminated union forces canon at the type level
// ============================================================================

interface BaseSagaStep<TData = unknown> {
  readonly id: string;
  readonly name: string;
  execute(ctx: SagaContext, data?: TData): Promise<SagaStepResult>;
  countermeasures?: StepCountermeasures;
}

/**
 * CompensableStep — pre-pivot step. The TS compiler requires `compensate()`;
 * any class implementing CompensableStep without compensate fails to compile.
 */
export interface CompensableStep<
  TData = unknown,
  TCompensationData = unknown,
> extends BaseSagaStep<TData> {
  readonly class: "compensable";
  compensate(ctx: SagaContext, compensationData?: TCompensationData): Promise<SagaStepResult>;
}

/**
 * PivotStep — point of no return. Has NO compensate method. After this step
 * commits, downstream failures trigger forward-recovery only (Azure §5).
 */
export interface PivotStep<TData = unknown> extends BaseSagaStep<TData> {
  readonly class: "pivot";
}

/**
 * RetryableStep — post-pivot step. Has NO compensate. Idempotent execution;
 * retried with backoff until success or terminal failure (Azure §8).
 */
export interface RetryableStep<TData = unknown> extends BaseSagaStep<TData> {
  readonly class: "retryable";
}

/**
 * Discriminated union of all valid step classes. The `class` field is the
 * discriminant; engine code switches on it instead of feature-detecting
 * compensate().
 */
export type SagaStep<TData = unknown, TCompensationData = unknown> =
  CompensableStep<TData, TCompensationData> | PivotStep<TData> | RetryableStep<TData>;

// ============================================================================
// SagaDefinition — pivotStepIndex obligatorio
// ============================================================================

export interface RetryPolicy {
  maxRetries: number;
  backoffMs: number;
  exponential: boolean;
}

/**
 * SagaDefinition declares a complete saga workflow. `pivotStepIndex` is the
 * runtime invariant that ties step ordering to canon classification:
 *   - steps[0..pivotStepIndex-1] MUST be class "compensable"
 *   - steps[pivotStepIndex]      MUST be class "pivot"
 *   - steps[pivotStepIndex+1..n] MUST be class "retryable"
 *
 * The `defineSaga()` factory enforces this structurally — instances obtained
 * via that factory are canon-by-construction. Direct object literals
 * matching this interface bypass the structural check; prefer the factory.
 */
export interface SagaDefinition {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly steps: readonly SagaStep[];
  readonly pivotStepIndex: number;
  readonly timeout?: number;
  readonly retryPolicy?: RetryPolicy;
}

/**
 * @function defineSaga
 * @description Canonical factory for saga definitions. Forces the preCommit/pivot/
 *              postCommit shape at the type system level — TS rejects passing a
 *              PivotStep into preCommit (it must be CompensableStep), a RetryableStep
 *              as pivot, etc. The resulting SagaDefinition has its pivotStepIndex
 *              derived from preCommit.length, so the runtime invariant holds by
 *              construction.
 * @param spec - The saga's identity, its steps by class, and its optional timeout and retry
 *               policy.
 * @returns The definition: the steps in order (preCommit, pivot, postCommit), the pivot's
 *          index, and the timeout and retry policy only when the spec gives them.
 * @example
 *   const saga = defineSaga({
 *     id: "post-publishing-saga",
 *     name: "Post Publishing",
 *     version: "2.0.0",
 *     preCommit: [validateStep, createStep],
 *     pivot: scheduleStep,
 *     postCommit: [waitStep, updateStatusStep],
 *     timeout: 30 * 60 * 1000,
 *     retryPolicy: { maxRetries: 3, backoffMs: 5_000, exponential: true },
 *   });
 */
export function defineSaga(spec: {
  id: string;
  name: string;
  version: string;
  preCommit: CompensableStep[];
  pivot: PivotStep;
  postCommit: RetryableStep[];
  timeout?: number;
  retryPolicy?: RetryPolicy;
}): SagaDefinition {
  return {
    id: spec.id,
    name: spec.name,
    version: spec.version,
    steps: [...spec.preCommit, spec.pivot, ...spec.postCommit],
    pivotStepIndex: spec.preCommit.length,
    ...(spec.timeout !== undefined && { timeout: spec.timeout }),
    ...(spec.retryPolicy && { retryPolicy: spec.retryPolicy }),
  };
}

// ============================================================================
// Saga Instance & Manager
// ============================================================================

/**
 * Runtime state of a running or terminated saga. Persisted in Postgres
 * (SagaInstance table) and cached in Redis. `nextRetryAt` is the persistence
 * mechanism for retry scheduling — survives process restarts; the recovery
 * checker resumes due retries on boot.
 */
export interface SagaInstance {
  id: string;
  definitionId: string;
  status: SagaStatus;
  currentStep: number;
  /**
   * Account that owns the persisted row — the tenant column as the database
   * holds it. It is the AUTHORITATIVE source when the engine resolves which
   * tenant a detached saga belongs to: a row repaired by a data migration
   * carries the true account here and nowhere else, so an instance that drops
   * it can never be scoped again.
   */
  accountId?: string;
  context: SagaContext;
  stepResults: SagaStepResult[];
  compensationResults: SagaStepResult[];
  startedAt: Date;
  completedAt?: Date;
  error?: string;
  retryCount: number;
  nextRetryAt?: Date;
  /**
   * Last write to the persisted row (`@updatedAt`), when the instance came from
   * one. OPTIONAL because an in-process instance has not been read back: a
   * freshly started saga carries no value here at all.
   *
   * It is the LIVENESS anchor of a compensating saga — the walk writes at its
   * transition and after every step — so the engine's compensation horizon is
   * measured from it. Absence therefore means "unknown", never "fresh": the
   * engine treats a missing value as SUSPICIOUS and re-reads the row rather
   * than judging the saga on a value it does not have.
   */
  updatedAt?: Date;
}

export interface SagaManager {
  registerSaga(definition: SagaDefinition): void;
  startSaga(definitionId: string, context: Partial<SagaContext>): Promise<SagaInstance>;
  continueSaga(sagaId: string): Promise<SagaInstance>;
  compensateSaga(sagaId: string): Promise<SagaInstance>;
  getSaga(sagaId: string): Promise<SagaInstance | null>;
  handleEvent(event: EventStoreEvent): Promise<void>;
}

// ============================================================================
// Helpers (post-publishing-saga internals)
// ============================================================================

interface CommandResult {
  success: boolean;
  error?: string;
  data?: Record<string, unknown>;
}

interface PostDataPayload {
  body?: string;
  channelIds?: string[];
  scheduledAt?: Date;
  postId?: string;
  [key: string]: unknown;
}

interface StepExecuteData {
  postData?: PostDataPayload;
  postId?: string;
  priority?: string;
  [key: string]: unknown;
}

/**
 * Saga mode discriminator. Drives which steps run end-to-end:
 *   - "draft":       Validate + Create only (skip schedule/wait/update via no-op pivot+retryable).
 *   - "schedule":    Validate + Create + Schedule jobs (worker publishes at scheduledAt).
 *   - "publish-now": All five steps run; saga waits for worker completion + finalizes status.
 */
export type SagaPostMode = "draft" | "schedule" | "publish-now";

function readMode(context: SagaContext): SagaPostMode {
  const raw = context.metadata.mode;
  if (raw === "draft" || raw === "schedule" || raw === "publish-now") {
    return raw;
  }
  return "publish-now";
}

function readPostData(context: SagaContext, data?: StepExecuteData): PostDataPayload | undefined {
  const fromMetadata = context.metadata.postData as PostDataPayload | undefined;
  return fromMetadata ?? data?.postData;
}

interface ValidateStepData {
  validatedData?: { channelIds: string[]; scheduledAt?: Date; [key: string]: unknown };
  [key: string]: unknown;
}

interface CreateStepData {
  postId?: string;
  version?: number;
  createdAt?: Date;
  initialStatus?: string;
  /** True when the saga reused an existing draft (postId provided by caller).
   * Compensation MUST NOT delete the post in that case. */
  skippedCreation?: boolean;
}

interface ScheduleStepData {
  jobIds?: string[];
  /**
   * The channel identities the pivot actually enqueued, index-aligned with
   * `jobIds` and in the same order.
   *
   * Recorded because the promotion that runs later must decide totality from
   * the channels that were SCHEDULED, not from a count: a count can only say
   * how many finished, never which ones, so an outcome naming fewer channels
   * than were scheduled would be indistinguishable from a complete one.
   */
  channelIds?: string[];
  channelCount?: number;
  scheduledAt?: Date;
}

/**
 * The publish jobs' state, as the wait step is allowed to learn it.
 *
 * A `Result` rather than a bare aggregate because the THIRD answer matters as
 * much as the counts: "I could not read the queue" is not "nothing has finished
 * yet", and a reader that fabricates an all-pending aggregate for an outage
 * hands the step the one shape it cannot tell from healthy in-flight work.
 */
export type PublishJobsStatusReader = (
  jobIds: string[]
) => Promise<Result<{ completed: number; failed: number; pending: number }, string>>;

/**
 * What the wait step learned about the publish jobs, as it recorded it.
 *
 * Every field is named rather than reached through an index signature: the
 * promotion step reads all four to decide whether the publish was total, and an
 * index signature would let a typo read `undefined` and fall through a
 * comparison that looks like it was made.
 */
interface CompletionStepData {
  totalJobs?: number;
  completed?: number;
  failed?: number;
  completedAt?: Date;
  publishingComplete?: boolean;
}

/** One channel's share of the publish outcome, as the saga observed it. */
interface PublishChannelReport {
  channelId: string;
  success: boolean;
}

/**
 * Builds the publish outcome the promotion command carries, or names the fact
 * the step could not establish.
 *
 * FAIL-CLOSED over ignorance, not only over known failure. `getJobStates` puts
 * every scheduled id in exactly one bucket and reads a missing job as failed,
 * so `failed === 0` together with `completed === totalJobs === channelIds.length`
 * is what makes "every channel the pivot enqueued published" decidable — and it
 * is decidable ONLY here, because the promotion sees no scheduled set beyond
 * the command it is handed. An outcome that cannot be shown to be total is not
 * total, so each branch below refuses instead of assuming.
 */
function readTotalPublishOutcome(context: SagaContext): Result<PublishChannelReport[], string> {
  const scheduling = context.stepData["schedule-publishing-jobs"] as ScheduleStepData | undefined;
  const channelIds = scheduling?.channelIds;
  const jobIds = scheduling?.jobIds;

  if (!Array.isArray(channelIds) || !Array.isArray(jobIds)) {
    // A saga persisted before the pivot recorded channel identities lands here
    // and fails closed rather than promoting an outcome nobody can match to a
    // scheduled set.
    return err(
      "The scheduling step recorded no channel identities: refusing to promote an outcome whose scheduled set is unknown"
    );
  }

  if (channelIds.length === 0) {
    return err("The scheduling step enqueued zero channels: a vacuous total is not a publish");
  }

  if (channelIds.length !== jobIds.length) {
    return err(
      `The scheduling step recorded ${channelIds.length} channels against ${jobIds.length} jobs: refusing an outcome that cannot be matched to the channels scheduled`
    );
  }

  const completion = context.stepData["wait-publishing-completion"] as
    CompletionStepData | undefined;

  if (completion?.publishingComplete !== true) {
    return err(
      "The wait step did not report publishing complete: refusing to promote an unfinished publish"
    );
  }

  if (completion.failed !== 0) {
    return err(
      `The wait step reported ${String(completion.failed)} failed publishing jobs: a partial publish is not promoted by this step`
    );
  }

  if (completion.completed !== channelIds.length || completion.totalJobs !== channelIds.length) {
    return err(
      `The wait step reported ${String(completion.completed)} of ${String(completion.totalJobs)} jobs complete for ${channelIds.length} scheduled channels: refusing an outcome that does not account for every channel`
    );
  }

  return ok(channelIds.map((channelId) => ({ channelId, success: true })));
}

// ============================================================================
// Step implementations (canon-classified)
// ============================================================================

/**
 * ValidatePostDataStep — class: compensable.
 * Pure validation; no external state mutated, so compensate is a no-op. Kept
 * explicit so the canon classification is self-documenting and the saga
 * walker doesn't need to special-case missing compensations.
 */
export class ValidatePostDataStep implements CompensableStep<StepExecuteData> {
  readonly id = "validate-post-data";
  readonly name = "Validate Post Data";
  readonly class = "compensable" as const;

  /**
   * @method execute
   * @description Validates the post data for the saga's mode and records it in the step's
   *              data. The post data comes from the saga's metadata, else from `data`; a
   *              missing or unknown mode reads as "publish-now". It fails when a draft names an
   *              existing post, when a new post has no body, when a schedule or publish-now
   *              selects no channel, and when a schedule has no `scheduledAt`.
   * @param context - The saga context: its metadata carries the mode and the post data.
   * @param data - Step input whose `postData` is read when the metadata holds none.
   * @returns Succeeded with the mode once the data is valid; failed naming the first rule it
   *          breaks, or with the error validation raised.
   */
  async execute(context: SagaContext, data?: StepExecuteData): Promise<SagaStepResult> {
    try {
      const postData = readPostData(context, data);
      const mode = readMode(context);

      const operatesOnExisting = typeof postData?.postId === "string" && postData.postId.length > 0;

      if (operatesOnExisting && mode === "draft") {
        return { outcome: "failed", error: "postId is not valid for mode=draft" };
      }

      if (!operatesOnExisting && !postData?.body) {
        return { outcome: "failed", error: "Post body is required" };
      }

      if (mode === "schedule" || mode === "publish-now") {
        if (!postData?.channelIds || postData.channelIds.length === 0) {
          return { outcome: "failed", error: "At least one channel must be selected" };
        }
      }

      if (mode === "schedule" && !postData.scheduledAt) {
        return { outcome: "failed", error: "scheduledAt is required for scheduled publishing" };
      }

      context.stepData[this.id] = {
        validatedData: postData,
        validatedAt: new Date(),
      };

      return { outcome: "succeeded", data: { validated: true, mode } };
    } catch (error) {
      return {
        outcome: "failed",
        error: error instanceof Error ? error.message : "Validation failed",
      };
    }
  }

  /**
   * @method compensate
   * @description Undoes nothing, because validation changes no external state.
   * @returns Succeeded, always.
   */
  async compensate(): Promise<SagaStepResult> {
    // No external state mutated by validation.
    return { outcome: "succeeded" };
  }
}

/**
 * CreatePostStep — class: compensable.
 * Creates a Post aggregate via post.create command. compensate() emits
 * post.delete on the created postId. Idempotency: when the saga reused
 * an existing draft (skippedCreation flag), compensate is a no-op so a
 * caller-owned post is never destroyed.
 */
export class CreatePostStep implements CompensableStep<StepExecuteData, CreateStepData> {
  readonly id = "create-post";
  readonly name = "Create Post";
  readonly class = "compensable" as const;
  /**
   * SemanticLock keyed by existing postId (when the saga operates on an
   * existing draft). New-post sagas mint a unique aggregate per saga so
   * they cannot conflict — the lock returns an empty key and the engine
   * skips acquisition for those.
   */
  readonly countermeasures: StepCountermeasures = {
    semanticLock: {
      acquireKey(ctx: SagaContext): string {
        const postData = ctx.metadata.postData as { postId?: string } | undefined;
        return postData?.postId ? `post-publishing:${postData.postId}` : "";
      },
    },
  };

  constructor(private executeCommand: (command: Command) => Promise<unknown>) {}

  /**
   * @method execute
   * @description Records the post the saga publishes. When the validated data names an
   *              existing post, it is reused as a DRAFT with no command sent, and marked so
   *              compensation never deletes it. Otherwise a `post.create` command, with the
   *              deterministic id `cmd-<sagaId>-create-post`, creates it, and the step keeps the
   *              post id the command answers (its placeholder aggregate id when the answer
   *              carries none) and the version (0 when it carries none).
   * @param context - The saga context: the validation step's data, else its metadata, gives
   *                  the post data; `userId` and `correlationId` go on the command.
   * @param data - Step input whose `postId` seeds the placeholder aggregate id and whose
   *               `postData` is read when neither the validation step nor the metadata holds any.
   * @returns Succeeded with the post id, and the compensation data that names it when the post
   *          was created; failed with the command's error when it was rejected or raised.
   */
  async execute(context: SagaContext, data?: StepExecuteData): Promise<SagaStepResult> {
    try {
      const validationData = context.stepData["validate-post-data"] as ValidateStepData | undefined;
      const postData = validationData?.validatedData || readPostData(context, data);

      const existingPostId =
        typeof postData?.postId === "string" && postData.postId.length > 0 ? postData.postId : null;

      if (existingPostId !== null) {
        const initialStatus = "DRAFT";
        context.stepData[this.id] = {
          postId: existingPostId,
          createdAt: new Date(),
          initialStatus,
          skippedCreation: true,
        };
        return {
          outcome: "succeeded",
          data: { postId: existingPostId, initialStatus, skippedCreation: true },
        };
      }

      const aggregateId = data?.postId || `post-${Date.now()}`;

      const createCommand: Command = {
        id: `cmd-${context.sagaId}-${this.id}`,
        type: "post.create",
        aggregateId,
        aggregateType: "Post",
        data: postData,
        metadata: {
          ...(context.userId && { userId: context.userId }),
          correlationId: context.correlationId,
          source: "PostPublishingSaga",
        },
        timestamp: new Date(),
      };

      const result = (await this.executeCommand(createCommand)) as CommandResult;

      if (!result.success) {
        // The command bus answers with its own boolean envelope; a failure with
        // no message still has to carry a cause, because the outcome's whole
        // point is that "failed" is never ambiguous.
        return {
          outcome: "failed",
          error: result.error ?? "Post creation was rejected",
        };
      }

      // The use case generates its own postId (PostId.generate()); the
      // aggregateId carried in the command was a placeholder. Always trust
      // the response — using createCommand.aggregateId here would carry a
      // phantom id that no other step (or repository) can resolve.
      const persistedPostId =
        typeof result.data?.postId === "string" ? result.data.postId : createCommand.aggregateId;
      const initialStatus = "DRAFT";

      context.stepData[this.id] = {
        postId: persistedPostId,
        version: typeof result.data?.version === "number" ? result.data.version : 0,
        createdAt: new Date(),
        initialStatus,
      };

      return {
        outcome: "succeeded",
        data: { postId: persistedPostId, initialStatus },
        compensationData: { postId: persistedPostId, initialStatus },
      };
    } catch (error) {
      return {
        outcome: "failed",
        error: error instanceof Error ? error.message : "Failed to create post",
      };
    }
  }

  /**
   * @method compensate
   * @description Deletes the post this step created, with a `post.delete` command whose id is
   *              the deterministic `cmd-<sagaId>-create-post-compensate`. A saga with no post
   *              id, or one that reused an existing draft, deletes nothing. The command's answer
   *              is not read: only a raised error fails the compensation.
   * @param context - The saga context: the step's own data is read when no compensation data
   *                  is given; `userId` and `correlationId` go on the command.
   * @param compensationData - The post id and reuse flag the forward step recorded.
   * @returns Succeeded when there is nothing to delete, when the draft was reused, or once the
   *          command is sent; failed with the error the command raised.
   */
  async compensate(
    context: SagaContext,
    compensationData?: CreateStepData
  ): Promise<SagaStepResult> {
    try {
      const compData =
        compensationData ?? (context.stepData[this.id] as CreateStepData | undefined);
      const postId = compData?.postId;

      if (!postId) {
        return { outcome: "succeeded" };
      }

      // Idempotency: a reused-existing-draft (caller-owned) is never deleted.
      if (compData?.skippedCreation === true) {
        return { outcome: "succeeded", data: { skippedCompensation: true, postId } };
      }

      const deleteCommand: Command = {
        id: `cmd-${context.sagaId}-${this.id}-compensate`,
        type: "post.delete",
        aggregateId: postId,
        aggregateType: "Post",
        data: { reason: "saga-compensation" },
        metadata: {
          ...(context.userId && { userId: context.userId }),
          correlationId: context.correlationId,
          source: "PostPublishingSaga:Compensation",
        },
        timestamp: new Date(),
      };

      await this.executeCommand(deleteCommand);

      return { outcome: "succeeded", data: { compensated: true, postId } };
    } catch (error) {
      return {
        outcome: "failed",
        error: error instanceof Error ? error.message : "Compensation failed",
      };
    }
  }
}

/**
 * SchedulePublishingJobsStep — class: PIVOT (point of no return).
 *
 * Once publish jobs are enqueued in BullMQ, the workers may execute them
 * before any compensation could cancel them — the provider may already have
 * received the post (Azure §5: "after a pivot transaction succeeds,
 * compensable transactions are no longer relevant"). Therefore this step
 * has NO compensate(): rolling it back would create misleading semantics.
 *
 * Failure during enqueue (before any job is accepted by BullMQ) IS still
 * recoverable in practice — the engine retries the step within the saga's
 * retry policy. Once the engine moves past the retry budget, the saga
 * transitions to FAILED without compensation.
 *
 * For mode="draft", this step short-circuits with success (no jobs to
 * schedule) — the canon class remains "pivot" because the discriminant is
 * structural, not behavioral; the actual no-side-effect path makes the
 * pivot a no-op for that mode without changing the saga's classification.
 */
export class SchedulePublishingJobsStep implements PivotStep<StepExecuteData> {
  readonly id = "schedule-publishing-jobs";
  readonly name = "Schedule Publishing Jobs";
  readonly class = "pivot" as const;
  countermeasures?: StepCountermeasures;

  constructor(private queueJob: (job: Record<string, unknown>) => Promise<string>) {}

  /**
   * @method execute
   * @description Enqueues one publish job per channel of the validated post data, each
   *              carrying the post, the channel, the run time, the priority, the saga's tenant
   *              (`metadata.accountId`), the saga id and the correlation id, and records the job
   *              ids with the channels they publish, index for index. In draft mode it enqueues
   *              nothing. A publish-now job runs now, a scheduled one at its `scheduledAt` (now
   *              when that is absent); the priority is the metadata's, else the step input's,
   *              else NORMAL. It fails before enqueueing anything when the create step recorded
   *              no post id and the step input names none, or when the metadata carries no
   *              tenant.
   * @param context - The saga context: the mode, the tenant and the priority in its metadata,
   *                  and the post id and validated data of the earlier steps.
   * @param data - Step input read for the post id, the post data and the priority when the
   *               earlier steps and the metadata hold none.
   * @returns Succeeded with the job ids and the channel count; failed with the reason, or with
   *          the error enqueueing raised.
   */
  async execute(context: SagaContext, data?: StepExecuteData): Promise<SagaStepResult> {
    try {
      const mode = readMode(context);

      if (mode === "draft") {
        context.stepData[this.id] = { jobIds: [], channelIds: [], channelCount: 0 };
        return {
          outcome: "succeeded",
          data: { skipped: true, reason: "draft-mode", jobIds: [], channelCount: 0 },
        };
      }

      const createData = context.stepData["create-post"] as CreateStepData | undefined;
      const postId = createData?.postId || data?.postId;

      if (!postId) {
        return { outcome: "failed", error: "Post ID not found from previous step" };
      }

      const validationData = context.stepData["validate-post-data"] as ValidateStepData | undefined;
      const resolved = validationData?.validatedData || readPostData(context, data);
      const channelIds = resolved?.channelIds || [];
      const scheduledAt = mode === "publish-now" ? new Date() : resolved?.scheduledAt || new Date();
      const priority =
        (context.metadata.priority as string | undefined) || data?.priority || "NORMAL";

      // Thread the saga's tenant into each publish job so the worker scopes its
      // credential/channel lookups. `metadata.accountId` is populated at saga
      // start and this step is the ONLY producer of publish jobs, so it is the
      // last place with authoritative tenant knowledge.
      //
      // Fail CLOSED when it is missing: the job's payload is the worker's one
      // source of a tenant, and the worker refuses a job that names none, so
      // enqueueing it would only defer the failure past the pivot. The saga
      // fails here instead, while it still knows why.
      const rawAccountId = context.metadata.accountId;
      if (typeof rawAccountId !== "string" || rawAccountId.length === 0) {
        return {
          outcome: "failed",
          error: "Saga metadata carries no accountId: refusing to enqueue an unscoped publish job",
        };
      }
      const accountId = rawAccountId;

      const jobIds: string[] = [];
      // The channels this step actually enqueued, appended in lockstep with
      // their job ids so index i of one names index i of the other. The
      // promotion that runs later decides totality from THIS list rather than
      // from `channelCount`, because a count cannot say which channels were
      // scheduled and an outcome naming fewer would read as complete.
      const enqueuedChannelIds: string[] = [];

      for (const channelId of channelIds) {
        const jobId = await this.queueJob({
          type: "publish-post",
          postId,
          channelId,
          scheduledAt,
          priority,
          accountId,
          sagaId: context.sagaId,
          correlationId: context.correlationId,
        });
        jobIds.push(jobId);
        enqueuedChannelIds.push(channelId);
      }

      context.stepData[this.id] = {
        jobIds,
        channelIds: enqueuedChannelIds,
        channelCount: channelIds.length,
        scheduledAt,
      };

      return {
        outcome: "succeeded",
        data: { jobIds, channelCount: channelIds.length },
      };
    } catch (error) {
      return {
        outcome: "failed",
        error: error instanceof Error ? error.message : "Failed to schedule publishing jobs",
      };
    }
  }
}

/**
 * WaitForPublishingCompletionStep — class: retryable.
 *
 * Polls / waits for worker job completion via Redis pub/sub event resumption.
 * Idempotent by construction (re-checking job status produces the same
 * answer). While any job is OBSERVED still pending it returns the WAITING
 * outcome — "ask me again", which costs the saga no retry budget — and reserves
 * the failed outcome for a job that really ended in error, for scheduling data
 * that was never recorded, and for a queue whose state it could not read at
 * all. The worker's publish.job.completed event short-circuits the wait by
 * triggering SagaIntegration.handleEvent → executeSagaAsync; the engine's own
 * poll cadence is the safety net for an event that never arrives.
 *
 * For mode="draft" / "schedule", short-circuits with success (no jobs to
 * wait on). The canon class remains "retryable" structurally.
 */
export class WaitForPublishingCompletionStep implements RetryableStep {
  readonly id = "wait-publishing-completion";
  readonly name = "Wait for Publishing Completion";
  readonly class = "retryable" as const;

  constructor(private checkJobsStatus: PublishJobsStatusReader) {}

  /**
   * @method execute
   * @description Reads the state of the jobs the pivot enqueued and records the counts once
   *              none is pending. In draft and schedule mode it records an empty, complete
   *              publish and waits for nothing.
   * @param context - The saga context: the mode in its metadata and the pivot's job ids in its
   *                  step data.
   * @returns Waiting while a job is pending; succeeded once every job completed; failed when a
   *          job failed, when the pivot recorded no job, or when the queue could not be read.
   */
  async execute(context: SagaContext): Promise<SagaStepResult> {
    try {
      const mode = readMode(context);

      if (mode === "draft" || mode === "schedule") {
        context.stepData[this.id] = {
          totalJobs: 0,
          completed: 0,
          failed: 0,
          completedAt: new Date(),
          publishingComplete: true,
        };
        return {
          outcome: "succeeded",
          data: {
            skipped: true,
            reason: `${mode}-mode`,
            publishingComplete: true,
            completedJobs: 0,
            totalJobs: 0,
          },
        };
      }

      const schedulingData = context.stepData["schedule-publishing-jobs"] as
        ScheduleStepData | undefined;
      if (!schedulingData) {
        // A real failure, not an unfinished wait: this step cannot become
        // decidable by asking again, because the data it needs was never
        // recorded.
        return { outcome: "failed", error: "No scheduling data found from scheduling step" };
      }
      const { jobIds } = schedulingData;

      if (!jobIds || jobIds.length === 0) {
        return { outcome: "failed", error: "No jobs found from scheduling step" };
      }

      const observation = await this.checkJobsStatus(jobIds);

      if (!observation.ok) {
        // COULD NOT OBSERVE is not "nothing has finished yet". Reporting an
        // unreadable queue as waiting would make an outage byte-identical to
        // four channels healthily publishing, and waiting spends no budget — so
        // the first external signal would be a timeout half an hour later
        // instead of a step failure the retry policy already bounds.
        return {
          outcome: "failed",
          error: `Publishing job status could not be read: ${observation.error}`,
        };
      }
      const status = observation.value;

      if (status.pending > 0) {
        // Not decided yet. The channels are still publishing, and each sibling
        // that finishes re-enters this step — which is why this outcome must
        // never be an attempt against the retry budget.
        return { outcome: "waiting", reason: "Publishing jobs still in progress" };
      }

      context.stepData[this.id] = {
        totalJobs: jobIds.length,
        completed: status.completed,
        failed: status.failed,
        completedAt: new Date(),
        // Surface for UpdatePostStatusStep, which chooses no status of its own:
        // this flag and the three counters beside it are the facts it needs to
        // establish that EVERY scheduled channel published, and it refuses to
        // emit a promotion when any of them falls short.
        publishingComplete: status.failed === 0,
      };

      if (status.failed > 0) {
        return {
          outcome: "failed",
          error: `${status.failed} out of ${jobIds.length} publishing jobs failed`,
        };
      }

      return {
        outcome: "succeeded",
        data: {
          publishingComplete: true,
          completedJobs: status.completed,
          totalJobs: jobIds.length,
        },
      };
    } catch (error) {
      return {
        outcome: "failed",
        error: error instanceof Error ? error.message : "Failed to check publishing status",
      };
    }
  }
}

/**
 * UpdatePostStatusStep — class: retryable.
 *
 * A THIN FORWARDER of the publish outcome, and nothing else. It chooses no
 * target status: it reports which channels the pivot scheduled and whether each
 * published, and the aggregate decides what that means. Choosing here is what
 * let a saga report COMPLETED over a row that never left DRAFT — the emitter
 * picked a status and sent it on a command whose handler did not honour it.
 *
 * It FAILS CLOSED. Unless every precondition of a total success holds, no
 * command is emitted at all and the step reports the failed outcome naming the
 * fact it could not establish. A refusal that still emitted would hand the
 * promotion an outcome nobody vouched for.
 *
 * Post-pivot: if this step fails after retries, the saga is FAILED but cannot
 * roll back (the provider already received the post). Idempotent by
 * construction — the promotion answers an already-published post with success
 * and writes nothing — so a redelivered completion event never fails the saga.
 *
 * It forwards no `expectedVersion`. A create-time version never refreshes, so
 * seeding one made every retry of a still-editable DRAFT conflict; the
 * repository's in-transaction compare-and-swap, re-read on each attempt, is the
 * concurrency guard.
 *
 * For mode="draft" / "schedule", short-circuits with success (post already
 * left in DRAFT/SCHEDULED status by the create step).
 */
export class UpdatePostStatusStep implements RetryableStep {
  readonly id = "update-post-status";
  readonly name = "Update Post Status";
  readonly class = "retryable" as const;

  constructor(private executeCommand: (command: Command) => Promise<unknown>) {}

  /**
   * @method execute
   * @description Forwards the publish outcome to the post with a `post.complete-publishing`
   *              command (`POST_COMMANDS.COMPLETE_PUBLISHING`), whose id is the deterministic
   *              `cmd-<sagaId>-update-post-status`. It sends nothing unless the create step
   *              recorded a post id, the metadata carries a tenant, and the pivot's and the wait
   *              step's data show every scheduled channel published. In draft and schedule mode
   *              it sends nothing and succeeds.
   * @param context - The saga context: the mode and tenant in its metadata, and the post id,
   *                  the scheduled channels and the publish counts in its step data.
   * @returns Succeeded with the post id and the channel count once the command is accepted;
   *          failed naming the fact it could not establish, or with the command's error.
   */
  async execute(context: SagaContext): Promise<SagaStepResult> {
    try {
      const mode = readMode(context);

      if (mode === "draft" || mode === "schedule") {
        return { outcome: "succeeded", data: { skipped: true, reason: `${mode}-mode` } };
      }

      const createData = context.stepData["create-post"] as CreateStepData | undefined;
      const postId = createData?.postId;

      if (!postId) {
        return { outcome: "failed", error: "Post ID not found" };
      }

      // A redundant restatement of the pivot's own guard (see the
      // `rawAccountId` check in the schedule step), and deliberately so: this
      // value does not scope the promotion — `runAsSagaTenant` establishes the
      // tenant context from the saga row before the step runs, and the command
      // below carries no account field. D1 requires every precondition of this
      // step to be checked against THIS step's inputs, so a context that
      // reached the post-pivot step without an account is refused here rather
      // than trusted because an earlier step would have caught it.
      const accountId = context.metadata.accountId;
      if (typeof accountId !== "string" || accountId.length === 0) {
        return {
          outcome: "failed",
          error: "Saga metadata carries no accountId: refusing to promote an unscoped post",
        };
      }

      const outcome = readTotalPublishOutcome(context);
      if (!outcome.ok) {
        return { outcome: "failed", error: outcome.error };
      }

      const promoteCommand: Command = {
        id: `cmd-${context.sagaId}-${this.id}`,
        type: POST_COMMANDS.COMPLETE_PUBLISHING,
        aggregateId: postId,
        aggregateType: "Post",
        data: { outcome: { channels: outcome.value } },
        metadata: {
          ...(context.userId && { userId: context.userId }),
          correlationId: context.correlationId,
          source: "PostPublishingSaga",
        },
        timestamp: new Date(),
      };

      const result = (await this.executeCommand(promoteCommand)) as CommandResult;

      if (!result.success) {
        return {
          outcome: "failed",
          error: result.error ?? "The post publish promotion was rejected",
        };
      }

      context.stepData[this.id] = {
        promotedChannelCount: outcome.value.length,
        promotedAt: new Date(),
      };

      return {
        outcome: "succeeded",
        data: { postId, channelCount: outcome.value.length },
      };
    } catch (error) {
      return {
        outcome: "failed",
        error: error instanceof Error ? error.message : "Failed to promote the published post",
      };
    }
  }
}

// ============================================================================
// Saga factory — Post Publishing
// ============================================================================

/**
 * @function createPostPublishingSagaDefinition
 * @description Post Publishing Saga — canon-aligned definition.
 *
 *                preCommit (compensable):  Validate → Create
 *                pivot:                    Schedule (jobs enqueued; provider may execute)
 *                postCommit (retryable):   Wait → UpdateStatus
 *
 *              Pivot at index 2 (Schedule) reflects the "point of no return" canon: once
 *              jobs are accepted by BullMQ, workers may dispatch them to the provider
 *              before any saga-side compensation could fire. Its timeout is 30 minutes and
 *              its retry policy is `maxRetries: 3`, `backoffMs: 5000`, exponential.
 * @param executeCommand - Sends the create, delete and promotion commands to the command bus.
 * @param queueJob - Enqueues one publish job and answers its job id.
 * @param checkJobsStatus - Reads the state of the enqueued publish jobs.
 * @param getPostStatus - Optional reread implementation for the pivot step. Returns the current
 *                        Post.status (or null if missing). When provided, the pivot step gains a
 *                        RereadCheck countermeasure that aborts before enqueueing jobs if the
 *                        post is no longer DRAFT — closing the dirty-read window between Create
 *                        and Schedule (Azure §15-18).
 * @returns The saga definition, with the schedule step as its pivot.
 */
export function createPostPublishingSagaDefinition(
  executeCommand: (command: Command) => Promise<unknown>,
  queueJob: (job: Record<string, unknown>) => Promise<string>,
  checkJobsStatus: PublishJobsStatusReader,
  getPostStatus?: (postId: string) => Promise<string | null>
): SagaDefinition {
  const scheduleStep = new SchedulePublishingJobsStep(queueJob);

  if (getPostStatus) {
    scheduleStep.countermeasures = {
      rereadCheck: {
        async rereadBeforeUpdate(
          ctx: SagaContext
        ): Promise<{ stillValid: boolean; reason?: string }> {
          const createData = ctx.stepData["create-post"] as CreateStepData | undefined;
          const postId = createData?.postId;
          if (!postId) {
            return { stillValid: false, reason: "no postId in stepData" };
          }
          const status = await getPostStatus(postId);
          if (status !== "DRAFT") {
            return {
              stillValid: false,
              reason: `Post.status is ${status ?? "missing"}, expected DRAFT`,
            };
          }
          return { stillValid: true };
        },
      },
    };
  }

  return defineSaga({
    id: "post-publishing-saga",
    name: "Post Publishing Saga",
    version: "2.0.0",
    timeout: 30 * 60 * 1000,
    retryPolicy: {
      maxRetries: 3,
      backoffMs: 5000,
      exponential: true,
    },
    preCommit: [new ValidatePostDataStep(), new CreatePostStep(executeCommand)],
    pivot: scheduleStep,
    postCommit: [
      new WaitForPublishingCompletionStep(checkJobsStatus),
      new UpdatePostStatusStep(executeCommand),
    ],
  });
}

// ============================================================================
// Saga events + utilities
// ============================================================================

export const SAGA_EVENTS = {
  SAGA_STARTED: "saga.started",
  SAGA_STEP_COMPLETED: "saga.step.completed",
  SAGA_STEP_FAILED: "saga.step.failed",
  SAGA_COMPLETED: "saga.completed",
  SAGA_FAILED: "saga.failed",
  SAGA_COMPENSATION_STARTED: "saga.compensation.started",
  SAGA_COMPENSATION_COMPLETED: "saga.compensation.completed",
  SAGA_COMPENSATION_FAILED: "saga.compensation.failed",
} as const;

export const SagaStartedEventSchema = z.object({
  sagaId: z.string(),
  definitionId: z.string(),
  correlationId: z.string(),
  userId: z.string().optional(),
  startedAt: z.date(),
  totalSteps: z.number(),
});
export type SagaStartedEvent = z.infer<typeof SagaStartedEventSchema>;

export const SagaStepCompletedEventSchema = z.object({
  sagaId: z.string(),
  stepId: z.string(),
  stepName: z.string(),
  stepIndex: z.number(),
  // The audit record carries the same discriminator the engine branched on.
  // `waiting` is absent by construction: a step that has not finished writes
  // no step event at all, because one event per channel check is audit noise,
  // not audit history.
  result: z.discriminatedUnion("outcome", [
    z.object({ outcome: z.literal("succeeded"), data: z.unknown().optional() }),
    z.object({ outcome: z.literal("failed"), error: z.string() }),
  ]),
  completedAt: z.date(),
});
export type SagaStepCompletedEvent = z.infer<typeof SagaStepCompletedEventSchema>;

export const SagaCompletedEventSchema = z.object({
  sagaId: z.string(),
  definitionId: z.string(),
  correlationId: z.string(),
  status: z.enum(["COMPLETED", "FAILED", "COMPENSATED"]),
  completedAt: z.date(),
  duration: z.number(),
  stepsCompleted: z.number(),
  stepsFailed: z.number(),
});
export type SagaCompletedEvent = z.infer<typeof SagaCompletedEventSchema>;

/**
 * @function createSagaId
 * @description Mints a saga id unique to one run of a definition.
 * @param definitionId - The id of the saga definition the run executes.
 * @returns `saga-<definitionId>-<random UUID>`.
 */
export function createSagaId(definitionId: string): string {
  return `saga-${definitionId}-${globalThis.crypto.randomUUID()}`;
}

/**
 * Inputs for a saga context. A parameter object rather than a positional list:
 * `accountId` (the tenant scope) and `userId` (the acting identity) are both
 * optional strings, so a positional signature let one silently take the other's
 * slot — the exact confusion that put a user id in the tenant column.
 */
export interface CreateSagaContextInput {
  sagaId: string;
  correlationId: string;
  /** Account that owns the saga — the tenant scope for every persisted row. */
  accountId?: string;
  /** Customer user that started the saga — audit identity, never a tenant. */
  userId?: string;
  metadata?: Record<string, unknown>;
}

/**
 * @function createSagaContext
 * @description Builds the context a saga starts with: no step data and no events yet. An
 *              empty `userId` or `accountId` is left out rather than stored as a value.
 * @param input - The saga and correlation ids, the tenant, the acting user and the metadata.
 * @returns The context, with empty metadata when the input gives none.
 */
export function createSagaContext(input: CreateSagaContextInput): SagaContext {
  return {
    sagaId: input.sagaId,
    correlationId: input.correlationId,
    ...(input.userId && { userId: input.userId }),
    ...(input.accountId && { accountId: input.accountId }),
    metadata: input.metadata ?? {},
    stepData: {},
    events: [],
  };
}

/**
 * @function calculateSagaTimeout
 * @description Shares the saga's timeout out over its steps: the time left from a step on is
 *              the timeout scaled by the fraction of steps still to run, rounded down. A
 *              definition with no timeout, or a timeout of 0, counts as 30 minutes.
 * @param definition - The saga definition, with its steps and its optional timeout.
 * @param stepIndex - The index of the step about to run.
 * @returns The milliseconds left for the steps from `stepIndex` to the end.
 */
export function calculateSagaTimeout(definition: SagaDefinition, stepIndex: number): number {
  const remainingSteps = definition.steps.length - stepIndex;
  const baseTimeout = definition.timeout || 30 * 60 * 1000;
  return Math.floor(baseTimeout * (remainingSteps / definition.steps.length));
}
