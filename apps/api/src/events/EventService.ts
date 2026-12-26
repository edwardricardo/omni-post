/**
 * @file EventService.ts
 * @description High-level event service orchestrating Event Store, Publisher, and Handlers
 *              with publishing and persistence.
 * @layer infrastructure
 */

import { PrismaClient, Prisma } from "@infra/prisma";
import { Redis } from "ioredis";
import {
  EventStoreEvent,
  EventHandler,
  EVENT_TYPES,
  PostPublishedEvent as _PostPublishedEvent,
  UserActionEvent,
} from "@shared/types/events.js";
import type { BackgroundTaskScheduler } from "@observability/background-scheduler";
import { PostgreSQLEventStore } from "./EventStore.js";
import { RedisEventPublisher } from "./EventPublisher.js";
import { BaseService } from "../services/BaseService.js";
import { Result } from "@shared/types";

interface EventServiceConfig {
  prisma: PrismaClient;
  redis: Redis;
  scheduler: BackgroundTaskScheduler;
  enableReplay?: boolean;
  enableMetrics?: boolean;
}

export class EventService extends BaseService {
  private eventStore: PostgreSQLEventStore;
  private publisher: RedisEventPublisher;
  private handlers = new Map<string, Set<EventHandler>>();
  private isInitialized = false;
  private enableReplay: boolean;
  private enableMetrics: boolean;

  constructor(config: EventServiceConfig) {
    super("EventService");

    this.eventStore = new PostgreSQLEventStore({
      prisma: config.prisma,
      redis: config.redis,
    });

    this.publisher = new RedisEventPublisher({
      redis: config.redis,
      scheduler: config.scheduler,
      ...(config.enableMetrics !== undefined && { enableMetrics: config.enableMetrics }),
    });

    this.enableReplay = config.enableReplay || false;
    this.enableMetrics = config.enableMetrics || true;
  }

  /**
   * @method initialize
   * @description Registers the default handlers and marks the service ready. It appends and
   *              publishes no event: every API boot calls it, and a boot must not add a row to
   *              a freshly migrated database.
   * @returns Result<void> that is ok once the service is ready, or the error that stopped it
   */
  async initialize(): Promise<Result<void, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "initialize",
        metadata: { enableReplay: this.enableReplay, enableMetrics: this.enableMetrics },
      },
      async () => {
        if (this.isInitialized) {
          return;
        }

        // Subscribe publisher to handle events from store
        this.setupDefaultHandlers();

        this.isInitialized = true;
      }
    );
  }

  /**
   * @method appendEventInTx
   * @description Appends an event to the durable EventStore inside an externally-managed
   *   Prisma transaction. Used by callers (e.g. SagaManager) that need the event log to commit
   *   atomically with their own state mutation. The pub/sub broadcast does NOT happen here: call
   *   `broadcastEvent` after the outer transaction commits (best-effort fan-out).
   * @param tx - The Prisma transaction client the append runs in
   * @param event - The event to append to the stream `<aggregateType>:<aggregateId>`
   * @returns Resolves once the event is appended; rejects when the service is not initialized
   */
  async appendEventInTx(tx: Prisma.TransactionClient, event: EventStoreEvent): Promise<void> {
    if (!this.isInitialized) {
      throw new Error("Event Service not initialized");
    }
    await this.eventStore.appendInTx(tx, `${event.aggregateType}:${event.aggregateId}`, [event]);
  }

  /**
   * @method broadcastEvent
   * @description Broadcasts an event to in-process Redis pub/sub subscribers without touching the
   *   EventStore. Pair with `appendEventInTx` after the outer transaction commits to preserve the
   *   durable-first / broadcast-after semantic.
   * @param event - The event to publish to subscribers
   * @returns Result<void> that is ok once published, or the error message when the service is not
   *   initialized or the publish fails
   */
  async broadcastEvent(event: EventStoreEvent): Promise<Result<void, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "broadcastEvent",
        metadata: {
          eventType: event.type,
          aggregateType: event.aggregateType,
          aggregateId: event.aggregateId,
        },
      },
      async () => {
        if (!this.isInitialized) {
          throw new Error("Event Service not initialized");
        }
        await this.publisher.publish(event);
      }
    );
  }

  /**
   * @method publishEvents
   * @description Publishes several events in a batch: groups them by aggregate stream, appends each
   *   group to the EventStore, then publishes all of them to subscribers in one batch. An empty list
   *   is a no-op.
   * @param events - The events to store and publish
   * @returns Result<void> that is ok once the batch is stored and published, or the error message
   *   when the service is not initialized or a step fails
   */
  async publishEvents(events: EventStoreEvent[]): Promise<Result<void, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "publishEvents",
        metadata: { eventCount: events.length },
      },
      async () => {
        if (!this.isInitialized) {
          throw new Error("Event Service not initialized");
        }

        if (events.length === 0) {
          return;
        }

        // Group events by stream
        const eventsByStream = new Map<string, EventStoreEvent[]>();

        for (const event of events) {
          const streamId = `${event.aggregateType}:${event.aggregateId}`;
          if (!eventsByStream.has(streamId)) {
            eventsByStream.set(streamId, []);
          }
          eventsByStream.get(streamId)!.push(event);
        }

        // Store events by stream
        for (const [streamId, streamEvents] of eventsByStream) {
          await this.eventStore.append(streamId, streamEvents);
        }

        // Publish all events
        await this.publisher.publishBatch(events);
      }
    );
  }

  /**
   * @method registerHandler
   * @description Registers an event handler for an event type, tracking it in the service and
   *   subscribing it on the publisher.
   * @param eventType - The event type the handler listens to
   * @param handler - The handler to invoke for events of that type
   * @returns Nothing
   */
  registerHandler<T extends EventStoreEvent>(eventType: string, handler: EventHandler<T>): void {
    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, new Set());
    }

    this.handlers.get(eventType)!.add(handler);
    this.publisher.subscribe(eventType, handler);
  }

  /**
   * @method shutdown
   * @description Shuts the service down gracefully: stops the publisher, clears the tracked
   *   handlers and marks the service as not initialized.
   * @returns Result<void> that is ok once the service is stopped, or the error message when the
   *   publisher fails to stop
   */
  async shutdown(): Promise<Result<void, string>> {
    return this.executeWithErrorHandling(
      {
        operation: "shutdown",
      },
      async () => {
        await this.publisher.shutdown();
        this.handlers.clear();
        this.isInitialized = false;
      }
    );
  }

  /**
   * Setup default event handlers for common operations
   */
  private setupDefaultHandlers(): void {
    // Analytics handler - collect metrics from published posts
    this.registerHandler<_PostPublishedEvent>(EVENT_TYPES.POST_PUBLISHED, {
      eventType: EVENT_TYPES.POST_PUBLISHED,
      async handle(_event: _PostPublishedEvent) {
        // Here you could trigger analytics collection
        // await analyticsService.collectInitialMetrics(event.data);
      },
    });

    // User activity logging
    this.registerHandler<UserActionEvent>(EVENT_TYPES.USER_ACTION, {
      eventType: EVENT_TYPES.USER_ACTION,
      async handle(_event: UserActionEvent) {
        // Could integrate with audit logging
      },
    });

    // System health monitoring
    this.registerHandler(EVENT_TYPES.SYSTEM_HEALTH, {
      eventType: EVENT_TYPES.SYSTEM_HEALTH,
      async handle(event) {
        const data = event.data as { status: string; component: string; details: string };
        if (data.status !== "healthy") {
          // Could trigger alerts
          // await alertingService.sendHealthAlert(data);
        }
      },
    });
  }
}
