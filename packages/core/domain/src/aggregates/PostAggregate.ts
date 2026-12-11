/**
 * @file PostAggregate.ts
 * @description Aggregate root for Post — enforces publishing invariants, manages content and media attachments, and emits lifecycle domain events.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { AggregateRoot } from "./AggregateRoot.js";
import { PostId, ProjectId, MediaId, ContentId } from "../value-objects/EntityId.js";
import { Content, type ContentProps, type ContentLocale } from "../value-objects/Content.js";
import { PublishStatus, PUBLISH_STATUS } from "../value-objects/PublishStatus.js";
import { ScheduledTime } from "../value-objects/ScheduledTime.js";
import { MediaAttachment, type MediaAttachmentProps } from "../value-objects/MediaAttachment.js";
import { type ProviderType } from "../value-objects/Provider.js";
import {
  InvalidStateTransitionError,
  InvariantViolationError,
  EmptyValueError,
} from "../errors/index.js";
import {
  PostCreated,
  PostContentUpdated,
  PostScheduled,
  PostUnscheduled,
  PostPublishingStarted,
  PostPublished,
  PostPublishingFailed,
  PostCancelled,
  PostMediaAdded,
  PostMediaRemoved,
  PostSubmittedForReview,
  PostApproved,
  PostRejected,
} from "../events/PostEvents.js";

/**
 * Post creation input
 */
export interface CreatePostAggregateInput {
  projectId: ProjectId;
  body: string;
  title?: string;
  summary?: string;
  tags?: string[];
  locale?: ContentLocale;
  scheduledAt?: Date;
  timezone?: string;
}

/**
 * Post aggregate state for reconstitution
 */
export interface PostAggregateState {
  id: PostId;
  projectId: ProjectId;
  content: Content;
  status: PublishStatus;
  scheduledAt?: ScheduledTime;
  publishedAt?: Date;
  media: MediaAttachment[];
  createdAt: Date;
  updatedAt: Date;
  version: number;
}

/**
 * PostAggregate - Aggregate root for Post domain
 *
 * Manages:
 * - Post content
 * - Publishing state machine
 * - Media attachments
 * - Domain events
 *
 * @example
 * const result = PostAggregate.create({
 *   projectId,
 *   body: 'Hello world!',
 *   tags: ['announcement']
 * });
 * if (result.ok) {
 *   const post = result.value;
 *   post.schedule(futureDate);
 *   const events = post.domainEvents; // [PostCreated, PostScheduled]
 * }
 */
export class PostAggregate extends AggregateRoot<PostId> {
  private readonly _projectId: ProjectId;
  private _content: Content;
  private _status: PublishStatus;
  private _scheduledAt: ScheduledTime | undefined;
  private _publishedAt: Date | undefined;
  private readonly _media: MediaAttachment[];

  private constructor(id: PostId, state: Omit<PostAggregateState, "id">) {
    super(id, state.createdAt, state.version);
    this._projectId = state.projectId;
    this._content = state.content;
    this._status = state.status;
    this._scheduledAt = state.scheduledAt;
    this._publishedAt = state.publishedAt;
    this._media = [...state.media];

    if (state.updatedAt) {
      this._updatedAt = state.updatedAt;
    }
  }

  /**
   * @method create
   * @description Creates a post in DRAFT, or in SCHEDULED when a schedule is given, and raises
   *   PostCreated, followed by PostScheduled for a scheduled post.
   * @param input - The project, the content and the optional schedule of the post
   * @returns The new aggregate, or the error of an empty body or an invalid schedule
   */
  static create(
    input: CreatePostAggregateInput
  ): Result<PostAggregate, EmptyValueError | InvariantViolationError> {
    // Create content value object
    const contentResult = Content.create({
      body: input.body,
      ...(input.title !== undefined && { title: input.title }),
      ...(input.summary !== undefined && { summary: input.summary }),
      ...(input.tags !== undefined && { tags: input.tags }),
      ...(input.locale !== undefined && { locale: input.locale }),
    });

    if (!contentResult.ok) {
      return err(contentResult.error);
    }

    // Create scheduled time if provided
    let scheduledAt: ScheduledTime | undefined;
    let initialStatus = PublishStatus.draft();

    if (input.scheduledAt) {
      const scheduledResult = ScheduledTime.create({
        dateTime: input.scheduledAt,
        ...(input.timezone !== undefined && { timezone: input.timezone }),
      });
      if (!scheduledResult.ok) {
        return err(
          new InvariantViolationError(`Invalid scheduled time: ${scheduledResult.error.message}`)
        );
      }
      scheduledAt = scheduledResult.value;
      initialStatus = PublishStatus.scheduled();
    }

    const postId = PostId.generate();
    const now = new Date();

    const aggregate = new PostAggregate(postId, {
      projectId: input.projectId,
      content: contentResult.value,
      status: initialStatus,
      ...(scheduledAt !== undefined && { scheduledAt }),
      media: [],
      createdAt: now,
      updatedAt: now,
      version: 0,
    });

    // Raise creation event — use the actual locale from the content (default "en")
    aggregate.addDomainEvent(
      new PostCreated(
        postId.value,
        input.projectId.value,
        input.body,
        contentResult.value.locale,
        input.title
      )
    );

    // If scheduled, raise scheduled event
    if (scheduledAt) {
      aggregate.addDomainEvent(
        new PostScheduled(postId.value, scheduledAt.dateTime, scheduledAt.timezone)
      );
    }

    return ok(aggregate);
  }

  /**
   * @method reconstitute
   * @description Rebuilds a post from its persisted state without raising any event.
   * @param state - The persisted state of the post
   * @returns The aggregate
   */
  static reconstitute(state: PostAggregateState): PostAggregate {
    return new PostAggregate(state.id, state);
  }

  // Getters

  get entityType(): string {
    return "PostAggregate";
  }

  get projectId(): ProjectId {
    return this._projectId;
  }

  get content(): Content {
    return this._content;
  }

  get status(): PublishStatus {
    return this._status;
  }

  get scheduledAt(): ScheduledTime | undefined {
    return this._scheduledAt;
  }

  get publishedAt(): Date | undefined {
    return this._publishedAt ? new Date(this._publishedAt.getTime()) : undefined;
  }

  get media(): readonly MediaAttachment[] {
    return [...this._media];
  }

  // Status predicates

  get isDraft(): boolean {
    return this._status.isDraft();
  }

  get isScheduled(): boolean {
    return this._status.isScheduled();
  }

  get isPublishing(): boolean {
    return this._status.isPublishing();
  }

  get isPublished(): boolean {
    return this._status.isPublished();
  }

  get isFailed(): boolean {
    return this._status.isFailed();
  }

  get isPendingReview(): boolean {
    return this._status.isPendingReview();
  }

  get isEditable(): boolean {
    return this._status.isEditable();
  }

  // Domain behavior with events

  /**
   * @method updateContent
   * @description Replaces the body, title or tags of an editable post and raises
   *   PostContentUpdated carrying a fresh content version id.
   * @param props - The content fields to replace
   * @returns Ok, or the error of a post that is not editable or of an empty body
   */
  updateContent(
    props: Partial<ContentProps>
  ): Result<void, InvalidStateTransitionError | EmptyValueError> {
    if (!this.isEditable) {
      return err(new InvalidStateTransitionError(this._status.value, "EDIT", "Post"));
    }

    const previousBody = this._content.body;
    let newContent = this._content;

    if (props.body !== undefined) {
      const bodyResult = newContent.withBody(props.body);
      if (!bodyResult.ok) {
        return err(bodyResult.error);
      }
      newContent = bodyResult.value;
    }

    if (props.title !== undefined) {
      newContent = newContent.withTitle(props.title);
    }

    if (props.tags !== undefined) {
      newContent = newContent.withTags(props.tags);
    }

    // Subscribers of the event tell one content change from another by this id.
    const versionId = ContentId.generate();
    this._content = newContent;
    this.markUpdated();

    // Raise event
    this.addDomainEvent(
      new PostContentUpdated(this._id.value, previousBody, newContent.body, versionId.value)
    );

    return ok(undefined);
  }

  /**
   * @method schedule
   * @description Moves the post to SCHEDULED at the given time and raises PostScheduled.
   * @param scheduledAt - When the post is to be published
   * @param timezone - The timezone the time was chosen in, when given
   * @returns Ok, or the error of a transition the status does not allow or of an invalid time
   */
  schedule(
    scheduledAt: Date,
    timezone?: string
  ): Result<void, InvalidStateTransitionError | InvariantViolationError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.SCHEDULED)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.SCHEDULED, "Post")
      );
    }

    const scheduledResult = ScheduledTime.create({
      dateTime: scheduledAt,
      ...(timezone !== undefined && { timezone }),
    });
    if (!scheduledResult.ok) {
      return err(
        new InvariantViolationError(`Invalid scheduled time: ${scheduledResult.error.message}`)
      );
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.SCHEDULED);
    if (!transitionResult.ok) {
      return err(transitionResult.error);
    }

    this._status = transitionResult.value;
    this._scheduledAt = scheduledResult.value;
    this.markUpdated();

    // Raise event
    this.addDomainEvent(
      new PostScheduled(
        this._id.value,
        scheduledResult.value.dateTime,
        scheduledResult.value.timezone
      )
    );

    return ok(undefined);
  }

  /**
   * @method unschedule
   * @description Moves the post back to DRAFT, clears its schedule and raises PostUnscheduled
   *   when it had one.
   * @returns Ok, or the error of a transition the status does not allow
   */
  unschedule(): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.DRAFT)) {
      return err(new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.DRAFT, "Post"));
    }

    const previousScheduledAt = this._scheduledAt?.dateTime;

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.DRAFT);
    if (!transitionResult.ok) {
      return err(transitionResult.error);
    }

    this._status = transitionResult.value;
    this._scheduledAt = undefined;
    this.markUpdated();

    // Raise event
    if (previousScheduledAt) {
      this.addDomainEvent(new PostUnscheduled(this._id.value, previousScheduledAt));
    }

    return ok(undefined);
  }

  /**
   * @method startPublishing
   * @description Moves the post to PUBLISHING and raises PostPublishingStarted.
   * @param targetProviders - The providers the post is published to
   * @returns Ok, or the error of a transition the status does not allow
   */
  startPublishing(targetProviders: ProviderType[]): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.PUBLISHING)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.PUBLISHING, "Post")
      );
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.PUBLISHING);
    if (!transitionResult.ok) {
      return err(transitionResult.error);
    }

    this._status = transitionResult.value;
    this.markUpdated();

    // Raise event
    this.addDomainEvent(new PostPublishingStarted(this._id.value, targetProviders));

    return ok(undefined);
  }

  /**
   * @method markAsPublished
   * @description Moves the post to PUBLISHED, stamps its publication time and raises
   *   PostPublished.
   * @param providerResults - The outcome of each provider, by provider
   * @returns Ok, or the error of a transition the status does not allow
   */
  markAsPublished(
    providerResults: Record<string, { success: boolean; externalId?: string; error?: string }>
  ): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.PUBLISHED)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.PUBLISHED, "Post")
      );
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.PUBLISHED);
    if (!transitionResult.ok) {
      return err(transitionResult.error);
    }

    this._status = transitionResult.value;
    this._publishedAt = new Date();
    this.markUpdated();

    // Raise event
    this.addDomainEvent(new PostPublished(this._id.value, this._publishedAt, providerResults));

    return ok(undefined);
  }

  /**
   * @method markAsFailed
   * @description Moves the post to FAILED and raises PostPublishingFailed.
   * @param error - What went wrong
   * @param failedProviders - The providers the publication failed on
   * @param retryable - Whether the publication may be attempted again
   * @returns Ok, or the error of a transition the status does not allow
   */
  markAsFailed(
    error: string,
    failedProviders: ProviderType[],
    retryable: boolean = true
  ): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.FAILED)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.FAILED, "Post")
      );
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.FAILED);
    if (!transitionResult.ok) {
      return err(transitionResult.error);
    }

    this._status = transitionResult.value;
    this.markUpdated();

    // Raise event
    this.addDomainEvent(
      new PostPublishingFailed(this._id.value, error, failedProviders, retryable)
    );

    return ok(undefined);
  }

  /**
   * @method cancel
   * @description Moves the post to CANCELLED and raises PostCancelled with its previous status.
   * @param reason - Why the post was cancelled, when given
   * @returns Ok, or the error of a transition the status does not allow
   */
  cancel(reason?: string): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.CANCELLED)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.CANCELLED, "Post")
      );
    }

    const previousStatus = this._status.value;
    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.CANCELLED);
    if (!transitionResult.ok) {
      return err(transitionResult.error);
    }

    this._status = transitionResult.value;
    this.markUpdated();

    // Raise event
    this.addDomainEvent(new PostCancelled(this._id.value, previousStatus, reason));

    return ok(undefined);
  }

  /**
   * @method submitForReview
   * @description Submits the post for review (DRAFT -> PENDING_REVIEW) and raises
   *   PostSubmittedForReview.
   * @returns Ok, or the error of a transition the status does not allow
   */
  submitForReview(): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.PENDING_REVIEW)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.PENDING_REVIEW, "Post")
      );
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.PENDING_REVIEW);
    if (!transitionResult.ok) return err(transitionResult.error);

    this._status = transitionResult.value;
    this.markUpdated();
    this.addDomainEvent(new PostSubmittedForReview(this._id.value, this._projectId.value));

    return ok(undefined);
  }

  /**
   * @method returnToDraft
   * @description Returns the post to draft (PENDING_REVIEW -> DRAFT, the rejection path),
   *   clears its schedule and raises PostRejected.
   * @param reason - Why the post was rejected, when given
   * @returns Ok, or the error of a transition the status does not allow
   */
  returnToDraft(reason?: string): Result<void, InvalidStateTransitionError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.DRAFT)) {
      return err(new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.DRAFT, "Post"));
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.DRAFT);
    if (!transitionResult.ok) return err(transitionResult.error);

    this._status = transitionResult.value;
    this._scheduledAt = undefined;
    this.markUpdated();
    this.addDomainEvent(new PostRejected(this._id.value, reason));

    return ok(undefined);
  }

  /**
   * @method approveForScheduling
   * @description Approves the post and schedules it (PENDING_REVIEW -> SCHEDULED), raising
   *   PostApproved.
   * @param scheduledAt - When the post is to be published
   * @param timezone - The timezone the time was chosen in, when given
   * @returns Ok, or the error of a transition the status does not allow or of an invalid time
   */
  approveForScheduling(
    scheduledAt: Date,
    timezone?: string
  ): Result<void, InvalidStateTransitionError | InvariantViolationError> {
    if (!this._status.canTransitionTo(PUBLISH_STATUS.SCHEDULED)) {
      return err(
        new InvalidStateTransitionError(this._status.value, PUBLISH_STATUS.SCHEDULED, "Post")
      );
    }

    const scheduledResult = ScheduledTime.create({
      dateTime: scheduledAt,
      ...(timezone !== undefined && { timezone }),
    });
    if (!scheduledResult.ok) {
      return err(
        new InvariantViolationError(`Invalid scheduled time: ${scheduledResult.error.message}`)
      );
    }

    const transitionResult = this._status.transitionTo(PUBLISH_STATUS.SCHEDULED);
    if (!transitionResult.ok) return err(transitionResult.error);

    this._status = transitionResult.value;
    this._scheduledAt = scheduledResult.value;
    this.markUpdated();
    this.addDomainEvent(new PostApproved(this._id.value, scheduledAt));

    return ok(undefined);
  }

  /**
   * @method addMedia
   * @description Attaches a media item to an editable post and raises PostMediaAdded.
   * @param props - The media item to attach
   * @returns The attachment, or the error of a post that is not editable or of an invalid item
   */
  addMedia(props: MediaAttachmentProps): Result<MediaAttachment, InvalidStateTransitionError> {
    if (!this.isEditable) {
      return err(new InvalidStateTransitionError(this._status.value, "ADD_MEDIA", "Post"));
    }

    const mediaResult = MediaAttachment.create(props);
    if (!mediaResult.ok) {
      return err(new InvalidStateTransitionError(this._status.value, "ADD_MEDIA", "Post"));
    }

    const media = mediaResult.value;
    this._media.push(media);
    this.markUpdated();

    // Raise event
    this.addDomainEvent(new PostMediaAdded(this._id.value, media.id.value, media.type, media.url));

    return ok(media);
  }

  /**
   * @method removeMedia
   * @description Detaches a media item from an editable post and raises PostMediaRemoved when
   *   the post held it.
   * @param mediaId - The media item to detach
   * @returns Ok, or the error of a post that is not editable
   */
  removeMedia(mediaId: MediaId): Result<void, InvalidStateTransitionError> {
    if (!this.isEditable) {
      return err(new InvalidStateTransitionError(this._status.value, "REMOVE_MEDIA", "Post"));
    }

    const index = this._media.findIndex((m) => m.id.equals(mediaId));
    if (index !== -1) {
      this._media.splice(index, 1);
      this.markUpdated();

      // Raise event
      this.addDomainEvent(new PostMediaRemoved(this._id.value, mediaId.value));
    }

    return ok(undefined);
  }

  /**
   * @method isReadyForPublishing
   * @description Whether the post is scheduled and its time has passed.
   * @returns True when the post is due for publication
   */
  isReadyForPublishing(): boolean {
    if (!this.isScheduled || !this._scheduledAt) {
      return false;
    }
    return this._scheduledAt.hasPassed();
  }

  /**
   * @method toJSON
   * @description Serialises the post to primitives; the schedule and the publication time
   *   appear only when the post has them.
   * @returns The post's identifiers, content, status, media, version and dates
   */
  toJSON(): Record<string, unknown> {
    return {
      id: this._id.toString(),
      projectId: this._projectId.toString(),
      content: this._content.toJSON(),
      status: this._status.value,
      ...(this._scheduledAt && { scheduledAt: this._scheduledAt.toJSON() }),
      ...(this._publishedAt && { publishedAt: this._publishedAt.toISOString() }),
      media: this._media.map((m) => m.toJSON()),
      version: this.version,
      createdAt: this._createdAt.toISOString(),
      updatedAt: this._updatedAt.toISOString(),
    };
  }
}
