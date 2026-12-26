/**
 * @file EventStore.ts
 * @description PostgreSQL event store that publishes each appended event to
 *              Redis for real-time subscribers. Implements event sourcing with
 *              optimistic concurrency control.
 *              Uses the typed Prisma Client wherever the query maps cleanly;
 *              falls back to `Prisma.sql` inside the append transaction (which
 *              needs `MAX(version)` / `MAX(sequence)` aggregations + a batched
 *              `INSERT … VALUES (…)` that the Client cannot express) and in the
 *              cleanup's `NOT IN (SELECT … LIMIT n)` delete.
 * @layer infrastructure
 */

import { PrismaClient, Prisma } from "@infra/prisma";
import { withGucBoundTransaction } from "@infra/prisma/extensions/tenantGuc.js";
import { Redis } from "ioredis";
import {
  EventStoreEvent,
  EventStore as IEventStore,
  serializeEvent,
} from "@shared/types/events.js";
import { logger } from "../lib/logger.js";
import { getAmbientGucScope } from "../security/tenantContext.js";

interface EventStoreConfig {
  prisma: PrismaClient;
  redis: Redis;
  streamPrefix?: string;
  maxBatchSize?: number;
}

export class PostgreSQLEventStore implements IEventStore {
  private prisma: PrismaClient;
  private redis: Redis;
  private streamPrefix: string;
  private maxBatchSize: number;

  constructor(config: EventStoreConfig) {
    this.prisma = config.prisma;
    this.redis = config.redis;
    this.streamPrefix = config.streamPrefix || "stream:";
    this.maxBatchSize = config.maxBatchSize || 1000;
  }

  /**
   * @method append
   * @description Appends events to a stream in a transaction of its own, then publishes each one
   *   to Redis. An empty list writes nothing. More than the batch limit throws before any write; a
   *   version conflict or a database error is logged and rethrown, and nothing is published. A
   *   Redis failure after the commit is logged and swallowed, so the append still succeeds.
   * @param streamId - The stream, without the store's prefix
   * @param events - The events to append, in order
   * @param expectedVersion - The stream version the caller expects; when given, a different
   *   current version is a conflict
   */
  async append(
    streamId: string,
    events: EventStoreEvent[],
    expectedVersion?: number
  ): Promise<void> {
    if (events.length === 0) return;

    if (events.length > this.maxBatchSize) {
      throw new Error(`Cannot append more than ${this.maxBatchSize} events at once`);
    }

    try {
      // This transaction is INDEPENDENT of any enclosing unit of work, deliberately: the
      // store's enlisting door is `appendInTx(tx, ...)`, which a caller holding a transaction
      // calls to put its events in that transaction. Auto-joining here would take the choice
      // away from callers that append audit events which must survive a rollback.
      await withGucBoundTransaction(this.prisma, getAmbientGucScope(), async (tx) => {
        await this.appendInTx(tx, streamId, events, expectedVersion);
      });

      await this.publishEvents(events);
    } catch (error) {
      logger.error({ err: error, streamId }, "Failed to append events to stream");
      throw error;
    }
  }

  /**
   * @method appendInTx
   * @description Appends events to a stream inside the caller's transaction, so a caller that
   *   persists its own state (the saga engine, through `EventService.appendEventInTx`) commits
   *   both together. It publishes nothing: the caller broadcasts after its commit. Raw SQL is used
   *   because the version and sequence `MAX()` reads must run in the same transaction as the
   *   multi-row insert, which Prisma Client cannot express. An empty list writes nothing; more
   *   than the batch limit, a version conflict or a database error throws, and nothing is caught.
   * @param tx - The caller's open transaction
   * @param streamId - The stream, without the store's prefix
   * @param events - The events to append, in order
   * @param expectedVersion - The stream version the caller expects; when given, a different
   *   current version is a conflict
   */
  async appendInTx(
    tx: Prisma.TransactionClient,
    streamId: string,
    events: EventStoreEvent[],
    expectedVersion?: number
  ): Promise<void> {
    if (events.length === 0) return;
    if (events.length > this.maxBatchSize) {
      throw new Error(`Cannot append more than ${this.maxBatchSize} events at once`);
    }

    const fullStreamId = `${this.streamPrefix}${streamId}`;

    const currentVersionResult = await tx.$queryRaw<[{ version: number | null }]>(
      Prisma.sql`SELECT MAX(version) as version FROM "stored_events" WHERE stream_id = ${fullStreamId}`
    );

    const currentVersion = Number(currentVersionResult[0]?.version ?? 0);

    if (expectedVersion !== undefined && currentVersion !== expectedVersion) {
      throw new Error(
        `Concurrency conflict: expected version ${expectedVersion}, but current version is ${currentVersion}`
      );
    }

    const sequenceResult = await tx.$queryRaw<[{ next_sequence: number }]>(
      Prisma.sql`SELECT COALESCE(MAX(sequence), 0) + 1 as next_sequence FROM "stored_events"`
    );

    const nextSequence = Number(sequenceResult[0]?.next_sequence ?? 1);

    const eventsToInsert = events.map((event, index) => ({
      id: event.id,
      stream_id: fullStreamId,
      event_type: event.type,
      event_data: serializeEvent(event),
      metadata: JSON.stringify(event.metadata),
      version: currentVersion + index + 1,
      sequence: nextSequence + index,
      timestamp: event.timestamp,
      correlation_id: event.correlationId || null,
      causation_id: event.causationId || null,
    }));

    const valuesTuples = eventsToInsert.map(
      (evt) =>
        Prisma.sql`(${evt.id}, ${evt.stream_id}, ${evt.event_type}, ${evt.event_data}, ${evt.metadata}, ${evt.version}, ${evt.sequence}, ${evt.timestamp}, ${evt.correlation_id}, ${evt.causation_id})`
    );
    await tx.$executeRaw(
      Prisma.sql`INSERT INTO "stored_events" (
        id, stream_id, event_type, event_data, metadata,
        version, sequence, timestamp, correlation_id, causation_id
      ) VALUES ${Prisma.join(valuesTuples)}`
    );
  }

  /**
   * Publish events to Redis for real-time subscriptions.
   */
  private async publishEvents(events: EventStoreEvent[]): Promise<void> {
    try {
      const pipeline = this.redis.pipeline();

      for (const event of events) {
        const channel = `events:${event.type}`;
        const payload = serializeEvent(event);
        pipeline.publish(channel, payload);
      }

      await pipeline.exec();
    } catch (error) {
      logger.error({ err: error }, "Failed to publish events to Redis");
    }
  }

  /**
   * @method cleanup
   * @description Deletes the events older than `olderThan`, except the `keepMinimumEvents` most
   *   recent ones by global sequence, counted across every stream, so a replay window always
   *   remains. Raw SQL is used because Prisma Client cannot express the `NOT IN (SELECT … LIMIT n)`
   *   subquery. A database error is logged and rethrown.
   * @param olderThan - Events before this time may be deleted
   * @param keepMinimumEvents - How many of the newest events are never deleted (default 1000)
   * @returns The number of events deleted
   */
  async cleanup(olderThan: Date, keepMinimumEvents: number = 1000): Promise<number> {
    try {
      const deleted = await this.prisma.$executeRaw(
        Prisma.sql`DELETE FROM "stored_events"
        WHERE timestamp < ${olderThan}
        AND sequence NOT IN (
          SELECT sequence FROM "stored_events"
          ORDER BY sequence DESC
          LIMIT ${keepMinimumEvents}
        )`
      );

      return Number(deleted);
    } catch (error) {
      logger.error({ err: error }, "Failed to cleanup old events");
      throw error;
    }
  }
}
