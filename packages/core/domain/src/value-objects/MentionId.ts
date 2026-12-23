/**
 * @file MentionId.ts
 * @description Strongly-typed identifier for Mention aggregates (brand-listening).
 * @layer domain
 */
import { EntityId } from "./EntityId.js";

export class MentionId extends EntityId {
  protected readonly entityType = "MentionId";

  private constructor(value: string) {
    super(value);
  }

  /**
   * @method generate
   * @description Creates a new MentionId with a freshly generated UUID.
   * @returns A new MentionId instance
   */
  static generate(): MentionId {
    return new MentionId(EntityId.generateUUID());
  }

  /**
   * @method fromStringUnsafe
   * @description Creates a MentionId without validation (use only when id is known valid).
   * @param id - The UUID string
   * @returns A new MentionId instance
   */
  static fromStringUnsafe(id: string): MentionId {
    return new MentionId(id);
  }
}
