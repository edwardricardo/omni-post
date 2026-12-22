/**
 * @file CommentId.ts
 * @description Strongly-typed identifier for PostComment aggregates.
 * @layer domain
 */
import { EntityId } from "./EntityId.js";

export class CommentId extends EntityId {
  protected readonly entityType = "CommentId";

  private constructor(value: string) {
    super(value);
  }

  /**
   * @method generate
   * @description Creates a new CommentId with a freshly generated UUID.
   * @returns A new CommentId instance
   */
  static generate(): CommentId {
    return new CommentId(EntityId.generateUUID());
  }

  /**
   * @method fromStringUnsafe
   * @description Creates a CommentId without validation (use only when id is known to be valid).
   * @param id - The UUID string
   * @returns A new CommentId instance
   */
  static fromStringUnsafe(id: string): CommentId {
    return new CommentId(id);
  }
}
