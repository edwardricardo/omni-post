/**
 * @file Entity.ts
 * @description Base class for all domain entities — provides identity and creation/update timestamps.
 * @layer domain
 */

import { EntityId } from "../value-objects/EntityId.js";

/**
 * Base class for all domain entities
 *
 * @template TId - The type of entity identifier (extends EntityId)
 *
 * @example
 * class Post extends Entity<PostId> {
 *   constructor(id: PostId, props: PostProps) {
 *     super(id);
 *     // ...
 *   }
 * }
 */
export abstract class Entity<TId extends EntityId> {
  protected readonly _id: TId;
  protected readonly _createdAt: Date;
  protected _updatedAt: Date;

  protected constructor(id: TId, createdAt?: Date) {
    this._id = id;
    this._createdAt = createdAt ?? new Date();
    this._updatedAt = this._createdAt;
  }

  /**
   * Get the entity's unique identifier
   */
  get id(): TId {
    return this._id;
  }

  /**
   * Get the creation timestamp
   */
  get createdAt(): Date {
    return new Date(this._createdAt.getTime());
  }

  /**
   * Get the last update timestamp
   */
  get updatedAt(): Date {
    return new Date(this._updatedAt.getTime());
  }

  /**
   * Mark entity as updated (for internal use)
   */
  protected markUpdated(): void {
    this._updatedAt = new Date();
  }

  /**
   * @method toJSON
   * @description Converts the entity to a plain object for serialization.
   * @returns Plain object of the entity's state
   */
  abstract toJSON(): Record<string, unknown>;
}

/**
 * Props that all entities share
 */
export interface EntityProps {
  createdAt?: Date;
  updatedAt?: Date;
}
