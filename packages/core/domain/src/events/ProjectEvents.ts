/**
 * @file ProjectEvents.ts
 * @description Domain events emitted by the Project aggregate — crisis mode entry and exit notifications.
 * @layer domain
 */

import { BaseDomainEvent } from "./DomainEvent.js";

/**
 * Event emitted when a project enters crisis mode
 */
export class CrisisModeEntered extends BaseDomainEvent {
  readonly eventType = "CrisisModeEntered";
  readonly aggregateType = "Project";

  constructor(
    readonly aggregateId: string,
    readonly reason: string,
    readonly startedAt: Date
  ) {
    super(1);
  }

  /**
   * @method toPayload
   * @description Serializes the crisis mode entry into primitive values.
   * @returns The project id, the reason and the start time in ISO 8601
   */
  toPayload(): Record<string, unknown> {
    return {
      projectId: this.aggregateId,
      reason: this.reason,
      startedAt: this.startedAt.toISOString(),
    };
  }
}

/**
 * Event emitted when a project exits crisis mode
 */
export class CrisisModeExited extends BaseDomainEvent {
  readonly eventType = "CrisisModeExited";
  readonly aggregateType = "Project";

  constructor(
    readonly aggregateId: string,
    readonly reason: string,
    readonly startedAt: Date,
    readonly endedAt: Date,
    readonly durationMs: number
  ) {
    super(1);
  }

  /**
   * @method toPayload
   * @description Serializes the crisis mode exit into primitive values.
   * @returns The project id, the reason, the start and end times in ISO 8601 and the
   * duration in milliseconds
   */
  toPayload(): Record<string, unknown> {
    return {
      projectId: this.aggregateId,
      reason: this.reason,
      startedAt: this.startedAt.toISOString(),
      endedAt: this.endedAt.toISOString(),
      durationMs: this.durationMs,
    };
  }
}
