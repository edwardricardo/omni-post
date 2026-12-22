/**
 * @file PublishStatus.ts
 * @description Value object representing the publishing status of a post — immutable, with a defined state machine governing valid transitions.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { InvalidValueError, InvalidStateTransitionError } from "../errors/index.js";

/**
 * Valid publish status values
 */
export const PUBLISH_STATUS = {
  DRAFT: "DRAFT",
  PENDING_REVIEW: "PENDING_REVIEW",
  SCHEDULED: "SCHEDULED",
  PUBLISHING: "PUBLISHING",
  PUBLISHED: "PUBLISHED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
} as const;

export type PublishStatusValue = (typeof PUBLISH_STATUS)[keyof typeof PUBLISH_STATUS];

/**
 * Valid state transitions for publish status
 */
const VALID_TRANSITIONS: Record<PublishStatusValue, PublishStatusValue[]> = {
  [PUBLISH_STATUS.DRAFT]: [
    PUBLISH_STATUS.PENDING_REVIEW,
    PUBLISH_STATUS.SCHEDULED,
    PUBLISH_STATUS.PUBLISHING,
    PUBLISH_STATUS.CANCELLED,
  ],
  [PUBLISH_STATUS.PENDING_REVIEW]: [
    PUBLISH_STATUS.SCHEDULED, // Approved path
    PUBLISH_STATUS.DRAFT, // Rejected path
  ],
  [PUBLISH_STATUS.SCHEDULED]: [
    PUBLISH_STATUS.PUBLISHING,
    PUBLISH_STATUS.CANCELLED,
    PUBLISH_STATUS.DRAFT,
  ],
  [PUBLISH_STATUS.PUBLISHING]: [PUBLISH_STATUS.PUBLISHED, PUBLISH_STATUS.FAILED],
  [PUBLISH_STATUS.PUBLISHED]: [], // Terminal state
  [PUBLISH_STATUS.FAILED]: [
    PUBLISH_STATUS.DRAFT,
    PUBLISH_STATUS.SCHEDULED,
    PUBLISH_STATUS.PUBLISHING,
  ], // Can retry
  [PUBLISH_STATUS.CANCELLED]: [PUBLISH_STATUS.DRAFT], // Can be restored to draft
};

/**
 * PublishStatus - Immutable value object representing post publishing state
 *
 * @example
 * const status = PublishStatus.draft();
 * const scheduled = status.transitionTo('SCHEDULED');
 */
export class PublishStatus {
  private readonly _value: PublishStatusValue;

  private constructor(value: PublishStatusValue) {
    this._value = value;
  }

  /**
   * Get the raw status value
   */
  get value(): PublishStatusValue {
    return this._value;
  }

  /**
   * @method fromString
   * @description Creates a PublishStatus from its value, in any letter case.
   * @param value - The status value
   * @returns The PublishStatus, or InvalidValueError naming the valid values
   */
  static fromString(value: string): Result<PublishStatus, InvalidValueError> {
    const upperValue = value.toUpperCase();
    if (!Object.values(PUBLISH_STATUS).includes(upperValue as PublishStatusValue)) {
      return err(
        new InvalidValueError(
          "PublishStatus",
          value,
          `Invalid status: "${value}". Valid values: ${Object.values(PUBLISH_STATUS).join(", ")}`
        )
      );
    }
    return ok(new PublishStatus(upperValue as PublishStatusValue));
  }

  /**
   * @method draft
   * @description Factory for the DRAFT status.
   * @returns The DRAFT status
   */
  static draft(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.DRAFT);
  }

  /**
   * @method scheduled
   * @description Factory for the SCHEDULED status.
   * @returns The SCHEDULED status
   */
  static scheduled(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.SCHEDULED);
  }

  /**
   * @method publishing
   * @description Factory for the PUBLISHING status.
   * @returns The PUBLISHING status
   */
  static publishing(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.PUBLISHING);
  }

  /**
   * @method published
   * @description Factory for the PUBLISHED status.
   * @returns The PUBLISHED status
   */
  static published(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.PUBLISHED);
  }

  /**
   * @method failed
   * @description Factory for the FAILED status.
   * @returns The FAILED status
   */
  static failed(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.FAILED);
  }

  /**
   * @method pendingReview
   * @description Factory for the PENDING_REVIEW status.
   * @returns The PENDING_REVIEW status
   */
  static pendingReview(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.PENDING_REVIEW);
  }

  /**
   * @method cancelled
   * @description Factory for the CANCELLED status.
   * @returns The CANCELLED status
   */
  static cancelled(): PublishStatus {
    return new PublishStatus(PUBLISH_STATUS.CANCELLED);
  }

  /**
   * @method canTransitionTo
   * @description Check if transition to target status is valid
   * @param target - The status to move to
   * @returns Whether the state machine allows the move
   */
  canTransitionTo(target: PublishStatusValue): boolean {
    return VALID_TRANSITIONS[this._value].includes(target);
  }

  /**
   * @method transitionTo
   * @description Transition to a new status (returns new immutable instance)
   * @param target - The status to move to
   * @returns The new status, or InvalidStateTransitionError when the state machine forbids the move
   */
  transitionTo(target: PublishStatusValue): Result<PublishStatus, InvalidStateTransitionError> {
    if (!this.canTransitionTo(target)) {
      return err(new InvalidStateTransitionError(this._value, target, "PublishStatus"));
    }
    return ok(new PublishStatus(target));
  }

  /**
   * @method isDraft
   * @description Returns true if the status is DRAFT.
   * @returns Whether the status is DRAFT
   */
  isDraft(): boolean {
    return this._value === PUBLISH_STATUS.DRAFT;
  }

  /**
   * @method isScheduled
   * @description Returns true if the status is SCHEDULED.
   * @returns Whether the status is SCHEDULED
   */
  isScheduled(): boolean {
    return this._value === PUBLISH_STATUS.SCHEDULED;
  }

  /**
   * @method isPublishing
   * @description Returns true if the status is PUBLISHING.
   * @returns Whether the status is PUBLISHING
   */
  isPublishing(): boolean {
    return this._value === PUBLISH_STATUS.PUBLISHING;
  }

  /**
   * @method isPublished
   * @description Returns true if the status is PUBLISHED.
   * @returns Whether the status is PUBLISHED
   */
  isPublished(): boolean {
    return this._value === PUBLISH_STATUS.PUBLISHED;
  }

  /**
   * @method isFailed
   * @description Returns true if the status is FAILED.
   * @returns Whether the status is FAILED
   */
  isFailed(): boolean {
    return this._value === PUBLISH_STATUS.FAILED;
  }

  /**
   * @method isPendingReview
   * @description Returns true if the status is PENDING_REVIEW.
   * @returns Whether the status is PENDING_REVIEW
   */
  isPendingReview(): boolean {
    return this._value === PUBLISH_STATUS.PENDING_REVIEW;
  }

  /**
   * @method isCancelled
   * @description Returns true if the status is CANCELLED.
   * @returns Whether the status is CANCELLED
   */
  isCancelled(): boolean {
    return this._value === PUBLISH_STATUS.CANCELLED;
  }

  /**
   * @method isTerminal
   * @description Check if status is terminal (no further transitions possible)
   * @returns Whether the status allows no further transition
   */
  isTerminal(): boolean {
    return VALID_TRANSITIONS[this._value].length === 0;
  }

  /**
   * @method isEditable
   * @description Check if content can still be edited: a DRAFT or a FAILED post.
   * @returns Whether the post's content may change
   */
  isEditable(): boolean {
    return this._value === PUBLISH_STATUS.DRAFT || this._value === PUBLISH_STATUS.FAILED;
  }

  /**
   * @method validNextStatuses
   * @description Get list of valid next statuses
   * @returns A copy of the statuses this one may move to
   */
  validNextStatuses(): PublishStatusValue[] {
    return [...VALID_TRANSITIONS[this._value]];
  }

  /**
   * @method equals
   * @description Value equality of two statuses.
   * @param other - The status to compare
   * @returns True when both hold the same value
   */
  equals(other: PublishStatus): boolean {
    return this._value === other._value;
  }

  /**
   * @method toString
   * @description Returns the raw status value.
   * @returns The status value
   */
  toString(): string {
    return this._value;
  }

  /**
   * @method toJSON
   * @description Serialises the status as its raw value.
   * @returns The status value
   */
  toJSON(): string {
    return this._value;
  }
}
