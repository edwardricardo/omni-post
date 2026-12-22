/**
 * @file NotificationId.ts
 * @description Strongly-typed identifier for Notification entities.
 * @layer domain
 */
import { EntityId } from "./EntityId.js";

export class NotificationId extends EntityId {
  protected readonly entityType = "NotificationId";

  private constructor(value: string) {
    super(value);
  }

  /**
   * @method generate
   * @description Creates a new NotificationId with a freshly generated UUID.
   * @returns A new NotificationId instance
   */
  static generate(): NotificationId {
    return new NotificationId(EntityId.generateUUID());
  }

  /**
   * @method fromStringUnsafe
   * @description Creates a NotificationId without validation (use only when id is known to be valid).
   * @param id - The UUID string
   * @returns A new NotificationId instance
   */
  static fromStringUnsafe(id: string): NotificationId {
    return new NotificationId(id);
  }
}
