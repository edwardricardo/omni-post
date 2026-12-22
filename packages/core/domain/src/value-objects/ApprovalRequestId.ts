/**
 * @file ApprovalRequestId.ts
 * @description Strongly-typed identifier for ApprovalRequest aggregates.
 * @layer domain
 */
import { EntityId } from "./EntityId.js";

/**
 * @class ApprovalRequestId
 * @description Unique identifier for approval request aggregates.
 *   Wraps a UUID string with type safety.
 */
export class ApprovalRequestId extends EntityId {
  protected readonly entityType = "ApprovalRequestId";

  private constructor(value: string) {
    super(value);
  }

  /**
   * @method generate
   * @description Creates a new ApprovalRequestId with a freshly generated UUID.
   * @returns A new ApprovalRequestId instance
   */
  static generate(): ApprovalRequestId {
    return new ApprovalRequestId(EntityId.generateUUID());
  }

  /**
   * @method fromStringUnsafe
   * @description Creates an ApprovalRequestId without validation (use only when id is known to be valid).
   * @param id - The UUID string
   * @returns A new ApprovalRequestId instance
   */
  static fromStringUnsafe(id: string): ApprovalRequestId {
    return new ApprovalRequestId(id);
  }
}
