/**
 * @file AggregateRoot.ts
 * @description Base class for all aggregate roots — manages domain event collection, version tracking, and transactional consistency boundaries.
 * @layer domain
 */

import { Entity } from "../entities/Entity.js";
import { EntityId } from "../value-objects/EntityId.js";
import { type DomainEvent } from "../events/DomainEvent.js";

/**
 * Base class for aggregate roots
 *
 * An aggregate is a cluster of domain objects that can be treated as a single unit.
 * The aggregate root is the entry point to the aggregate - all operations go through it.
 *
 * Key responsibilities:
 * - Enforce invariants across the aggregate
 * - Collect domain events for later dispatch
 * - Provide transactional consistency boundary
 *
 * @template TId - The type of entity identifier
 */
export abstract class AggregateRoot<TId extends EntityId> extends Entity<TId> {
  private _domainEvents: DomainEvent[] = [];
  private _version: number = 0;

  protected constructor(id: TId, createdAt?: Date, version: number = 0) {
    super(id, createdAt);
    this._version = version;
  }

  /**
   * Get the aggregate version (for optimistic locking)
   */
  get version(): number {
    return this._version;
  }

  /**
   * Get uncommitted domain events
   */
  get domainEvents(): readonly DomainEvent[] {
    return [...this._domainEvents];
  }

  /**
   * Add a domain event to be dispatched
   */
  protected addDomainEvent(event: DomainEvent): void {
    this._domainEvents.push(event);
  }

  /**
   * @method clearDomainEvents
   * @description Drops the collected domain events once they have been persisted, so a later save
   *   does not write them again.
   */
  clearDomainEvents(): void {
    this._domainEvents = [];
  }

  /**
   * @method incrementVersion
   * @description Advances the aggregate version by one after a successful persistence.
   */
  incrementVersion(): void {
    this._version += 1;
  }
}
