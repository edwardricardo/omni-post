/**
 * @file CampaignStatus.ts
 * @description Value Object representing the lifecycle state of a Campaign.
 *   Enforces valid transitions: DRAFT→ACTIVE→PAUSED→COMPLETED→ARCHIVED.
 * @layer domain
 */

import { type Result, ok, err } from "@shared/types";
import { InvalidValueError, InvalidStateTransitionError } from "../errors/index.js";

/**
 * Valid campaign status values
 */
export const CAMPAIGN_STATUS = {
  DRAFT: "DRAFT",
  ACTIVE: "ACTIVE",
  PAUSED: "PAUSED",
  COMPLETED: "COMPLETED",
  ARCHIVED: "ARCHIVED",
} as const;

export type CampaignStatusValue = (typeof CAMPAIGN_STATUS)[keyof typeof CAMPAIGN_STATUS];

/**
 * Valid state transitions for campaign status
 */
const VALID_TRANSITIONS: Record<CampaignStatusValue, CampaignStatusValue[]> = {
  [CAMPAIGN_STATUS.DRAFT]: [CAMPAIGN_STATUS.ACTIVE],
  [CAMPAIGN_STATUS.ACTIVE]: [CAMPAIGN_STATUS.PAUSED, CAMPAIGN_STATUS.COMPLETED],
  [CAMPAIGN_STATUS.PAUSED]: [CAMPAIGN_STATUS.ACTIVE, CAMPAIGN_STATUS.ARCHIVED],
  [CAMPAIGN_STATUS.COMPLETED]: [CAMPAIGN_STATUS.ARCHIVED],
  [CAMPAIGN_STATUS.ARCHIVED]: [],
};

/**
 * @class CampaignStatus
 * @description Immutable value object representing the lifecycle state of a campaign.
 *   Follows the same pattern as PublishStatus with state machine validation.
 */
export class CampaignStatus {
  private readonly _value: CampaignStatusValue;

  private constructor(value: CampaignStatusValue) {
    this._value = value;
  }

  /**
   * @method value
   * @description Get the raw status value.
   */
  get value(): CampaignStatusValue {
    return this._value;
  }

  /**
   * @method fromString
   * @description Create a CampaignStatus from a string value.
   * @param value - The string value to parse
   * @returns Result with CampaignStatus on success, InvalidValueError on failure
   */
  static fromString(value: string): Result<CampaignStatus, InvalidValueError> {
    const upperValue = value.toUpperCase();
    if (!Object.values(CAMPAIGN_STATUS).includes(upperValue as CampaignStatusValue)) {
      return err(
        new InvalidValueError(
          "CampaignStatus",
          value,
          `Invalid status: "${value}". Valid values: ${Object.values(CAMPAIGN_STATUS).join(", ")}`
        )
      );
    }
    return ok(new CampaignStatus(upperValue as CampaignStatusValue));
  }

  // Factory methods

  /**
   * @method draft
   * @description Factory for the DRAFT status, where every campaign starts.
   * @returns The DRAFT status
   */
  static draft(): CampaignStatus {
    return new CampaignStatus(CAMPAIGN_STATUS.DRAFT);
  }

  /**
   * @method canTransitionTo
   * @description Check if transition to target status is valid.
   * @param target - The status to move to
   * @returns Whether the lifecycle allows the move
   */
  canTransitionTo(target: CampaignStatusValue): boolean {
    return VALID_TRANSITIONS[this._value].includes(target);
  }

  /**
   * @method transitionTo
   * @description Transition to a new status (returns new immutable instance).
   * @param target - The status to move to
   * @returns The new status, or InvalidStateTransitionError when the lifecycle forbids the move
   */
  transitionTo(target: CampaignStatusValue): Result<CampaignStatus, InvalidStateTransitionError> {
    if (!this.canTransitionTo(target)) {
      return err(new InvalidStateTransitionError(this._value, target, "CampaignStatus"));
    }
    return ok(new CampaignStatus(target));
  }

  // Status predicates

  /**
   * @method isDraft
   * @description Returns true if the status is DRAFT.
   * @returns Whether the status is DRAFT
   */
  isDraft(): boolean {
    return this._value === CAMPAIGN_STATUS.DRAFT;
  }

  /**
   * @method isPaused
   * @description Returns true if the status is PAUSED.
   * @returns Whether the status is PAUSED
   */
  isPaused(): boolean {
    return this._value === CAMPAIGN_STATUS.PAUSED;
  }

  /**
   * @method isCompleted
   * @description Returns true if the status is COMPLETED.
   * @returns Whether the status is COMPLETED
   */
  isCompleted(): boolean {
    return this._value === CAMPAIGN_STATUS.COMPLETED;
  }

  /**
   * @method isArchived
   * @description Returns true if the status is ARCHIVED.
   * @returns Whether the status is ARCHIVED
   */
  isArchived(): boolean {
    return this._value === CAMPAIGN_STATUS.ARCHIVED;
  }

  /**
   * @method isTerminal
   * @description Check if status is terminal (no further transitions possible).
   * @returns Whether the status allows no further transition
   */
  isTerminal(): boolean {
    return VALID_TRANSITIONS[this._value].length === 0;
  }

  /**
   * @method validNextStatuses
   * @description Get list of valid next statuses.
   * @returns A copy of the statuses this one may move to
   */
  validNextStatuses(): CampaignStatusValue[] {
    return [...VALID_TRANSITIONS[this._value]];
  }

  /**
   * @method equals
   * @description Value equality of two statuses.
   * @param other - The status to compare
   * @returns True when both hold the same value
   */
  equals(other: CampaignStatus): boolean {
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
