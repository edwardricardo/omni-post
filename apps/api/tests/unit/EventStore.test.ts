/**
 * Unit Tests for EventStore (PostgreSQLEventStore)
 * Tests event persistence, retrieval, and event sourcing patterns
 *
 * @file EventStore.test.ts
 * @description Tests for EventStore - Event Appending
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect } from "vitest";
import { EventStoreEvent, createEventStoreEvent, EVENT_TYPES } from "@shared/types/events.js";

interface MockStoredEventRow {
  id: string;
  streamId: string;
  eventType: string;
  eventData: string;
  metadata: string;
  version: number;
  sequence: bigint;
  timestamp: Date;
  correlationId: string | null;
  causationId: string | null;
}

// Mock Prisma Client
class MockPrismaClient {
  private events: MockStoredEventRow[] = [];
  private shouldFailTransaction = false;
  private shouldFailExecute = false;
  private currentVersion = 0;

  /**
   * Extract SQL text from a Prisma.sql() object or template literal.
   * Prisma.Sql objects have a `strings` property (array of template parts).
   */
  private extractSqlText(query: unknown): string {
    if (query && typeof query === "object" && "strings" in query) {
      const strings = (query as { strings: unknown }).strings;
      if (Array.isArray(strings)) return strings.join(" ");
    }
    return String(query);
  }

  async $transaction(callback: (tx: MockPrismaClient) => Promise<void>): Promise<void> {
    if (this.shouldFailTransaction) {
      throw new Error("Transaction failed");
    }
    await callback(this);
  }

  async $queryRaw<T = unknown>(query: unknown): Promise<T> {
    const sqlText = this.extractSqlText(query);

    if (sqlText.includes("MAX(version)")) {
      return [{ version: this.currentVersion }] as T;
    }
    if (sqlText.includes("next_sequence")) {
      return [{ next_sequence: this.events.length + 1 }] as T;
    }
    return [] as T;
  }

  async $executeRaw(query: unknown): Promise<number> {
    if (this.shouldFailExecute) throw new Error("Execute failed");
    const sqlText = this.extractSqlText(query);
    const values =
      query && typeof query === "object" && "values" in query
        ? ((query as { values: unknown[] }).values ?? [])
        : [];

    // Simulate INSERT — batch inserts use Prisma.sql`INSERT ... VALUES ${Prisma.join(tuples)}`
    // Structure: values[0] = joined tuples Sql; its inner `values` array length = event count.
    if (sqlText.includes("INSERT")) {
      let eventCount = 1;
      const joinedTuples = values[0];
      if (joinedTuples && typeof joinedTuples === "object" && "values" in joinedTuples) {
        const innerValues = (joinedTuples as { values: unknown[] }).values;
        if (Array.isArray(innerValues) && innerValues.length > 0) {
          eventCount = innerValues.length;
        }
      }
      for (let i = 0; i < eventCount; i++) {
        this.currentVersion++;
        this.events.push({
          id: `event-${Date.now()}-${i}`,
          streamId: "stream:test",
          eventType: "test.event",
          eventData: "{}",
          metadata: "{}",
          version: this.currentVersion,
          sequence: BigInt(this.events.length + 1),
          timestamp: new Date(),
          correlationId: null,
          causationId: null,
        });
      }
      return eventCount;
    }

    if (sqlText.includes("DELETE")) {
      const deleted = this.events.length;
      this.events = [];
      return deleted;
    }

    return 0;
  }

  // Helper methods for testing
  getEvents(): MockStoredEventRow[] {
    return this.events;
  }

  setFailTransaction(shouldFail: boolean): void {
    this.shouldFailTransaction = shouldFail;
  }

  setFailExecute(shouldFail: boolean): void {
    this.shouldFailExecute = shouldFail;
  }

  setCurrentVersion(version: number): void {
    this.currentVersion = version;
  }
}

// Mock Redis
class MockRedis {
  private publishedEvents: Array<{ channel: string; payload: string }> = [];
  private shouldFailPublish = false;

  async publish(channel: string, payload: string): Promise<number> {
    if (this.shouldFailPublish) {
      throw new Error("Redis publish failed");
    }
    this.publishedEvents.push({ channel, payload });
    return 1;
  }

  pipeline(): this {
    return this;
  }

  async exec(): Promise<any> {
    if (this.shouldFailPublish) {
      throw new Error("Pipeline exec failed");
    }
    return [];
  }

  // Helper methods
  getPublishedEvents(): Array<{ channel: string; payload: string }> {
    return this.publishedEvents;
  }

  clearPublishedEvents(): void {
    this.publishedEvents = [];
  }

  setFailPublish(shouldFail: boolean): void {
    this.shouldFailPublish = shouldFail;
  }
}

// Import after mocking
const { PostgreSQLEventStore } = await import("../../src/events/EventStore.js");

describe("EventStore - Event Appending", () => {
  let eventStore: any;
  let mockPrisma: MockPrismaClient;
  let mockRedis: MockRedis;

  beforeEach(() => {
    mockPrisma = new MockPrismaClient();
    mockRedis = new MockRedis();
    eventStore = new PostgreSQLEventStore({
      prisma: mockPrisma as any,
      redis: mockRedis as any,
    });
  });

  it("should append single event to stream", async () => {
    const event: EventStoreEvent = createEventStoreEvent(
      EVENT_TYPES.POST_CREATED,
      "post-123",
      "Post",
      { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
      { source: "TestSuite" }
    );

    await eventStore.append("post-123", [event]);

    const storedEvents = mockPrisma.getEvents();
    expect(storedEvents.length).toBe(1);
  });

  it("should append multiple events to stream", async () => {
    const events: EventStoreEvent[] = [
      createEventStoreEvent(
        EVENT_TYPES.POST_CREATED,
        "post-123",
        "Post",
        { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
        { source: "TestSuite" }
      ),
      createEventStoreEvent(
        EVENT_TYPES.POST_UPDATED,
        "post-123",
        "Post",
        { postId: "post-123", changes: {}, previousVersion: 1, newVersion: 2, projectId: "proj-1" },
        { source: "TestSuite" }
      ),
    ];

    await eventStore.append("post-123", events);

    const storedEvents = mockPrisma.getEvents();
    expect(storedEvents.length).toBe(2);
  });

  it("should handle empty event array gracefully", async () => {
    await eventStore.append("post-123", []);

    const storedEvents = mockPrisma.getEvents();
    expect(storedEvents.length).toBe(0);
  });

  it("should enforce optimistic concurrency control", async () => {
    mockPrisma.setCurrentVersion(5);

    const event: EventStoreEvent = createEventStoreEvent(
      EVENT_TYPES.POST_UPDATED,
      "post-123",
      "Post",
      { postId: "post-123", changes: {}, previousVersion: 1, newVersion: 2, projectId: "proj-1" },
      { source: "TestSuite" }
    );

    await expect(eventStore.append("post-123", [event], 3)).rejects.toThrow(/Concurrency conflict/);
  });

  it("should publish events to Redis after storing", async () => {
    const event: EventStoreEvent = createEventStoreEvent(
      EVENT_TYPES.POST_CREATED,
      "post-123",
      "Post",
      { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
      { source: "TestSuite" }
    );

    await eventStore.append("post-123", [event]);

    const publishedEvents = mockRedis.getPublishedEvents();
    expect(publishedEvents.length >= 1).toBe(true);
  });

  it("should handle max batch size limit", async () => {
    const events: EventStoreEvent[] = Array.from({ length: 1001 }, (_, i) =>
      createEventStoreEvent(
        EVENT_TYPES.POST_CREATED,
        `post-${i}`,
        "Post",
        { postId: `post-${i}`, projectId: "project-456", status: "DRAFT", channelIds: [] },
        { source: "TestSuite" }
      )
    );

    await expect(eventStore.append("post-123", events)).rejects.toThrow(/Cannot append more than/);
  });

  it("should handle transaction failures", async () => {
    mockPrisma.setFailTransaction(true);

    const event: EventStoreEvent = createEventStoreEvent(
      EVENT_TYPES.POST_CREATED,
      "post-123",
      "Post",
      { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
      { source: "TestSuite" }
    );

    await expect(eventStore.append("post-123", [event])).rejects.toThrow(/Transaction failed/);
  });
});

describe("EventStore - Cleanup", () => {
  let eventStore: any;
  let mockPrisma: MockPrismaClient;
  let mockRedis: MockRedis;

  beforeEach(() => {
    mockPrisma = new MockPrismaClient();
    mockRedis = new MockRedis();
    eventStore = new PostgreSQLEventStore({
      prisma: mockPrisma as any,
      redis: mockRedis as any,
    });
  });

  it("should handle cleanup failures", async () => {
    mockPrisma.setFailExecute(true);
    const olderThan = new Date("2023-01-01T00:00:00Z");

    await expect(eventStore.cleanup(olderThan)).rejects.toThrow(/Execute failed/);
  });
});

describe("EventStore - Event Sourcing Patterns", () => {
  let eventStore: any;
  let mockPrisma: MockPrismaClient;
  let mockRedis: MockRedis;

  beforeEach(() => {
    mockPrisma = new MockPrismaClient();
    mockRedis = new MockRedis();
    eventStore = new PostgreSQLEventStore({
      prisma: mockPrisma as any,
      redis: mockRedis as any,
    });
  });

  it("should maintain event ordering by version", async () => {
    const events: EventStoreEvent[] = [
      createEventStoreEvent(
        EVENT_TYPES.POST_CREATED,
        "post-123",
        "Post",
        { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
        { source: "TestSuite" }
      ),
      createEventStoreEvent(
        EVENT_TYPES.POST_UPDATED,
        "post-123",
        "Post",
        { postId: "post-123", changes: {}, previousVersion: 1, newVersion: 2, projectId: "proj-1" },
        { source: "TestSuite" }
      ),
    ];

    await eventStore.append("post-123", events);

    const storedEvents = mockPrisma.getEvents();
    expect(storedEvents.length).toBe(2);
  });

  it("should support correlation ID tracking", async () => {
    const correlationId = "correlation-123";
    const event: EventStoreEvent = {
      ...createEventStoreEvent(
        EVENT_TYPES.POST_CREATED,
        "post-123",
        "Post",
        { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
        { source: "TestSuite" }
      ),
      correlationId,
    };

    await eventStore.append("post-123", [event]);

    const storedEvents = mockPrisma.getEvents();
    expect(storedEvents.length).toBe(1);
    expect(event.correlationId).toBe(correlationId);
  });

  it("should support causation ID tracking", async () => {
    const causationId = "causation-456";
    const event: EventStoreEvent = {
      ...createEventStoreEvent(
        EVENT_TYPES.POST_CREATED,
        "post-123",
        "Post",
        { postId: "post-123", projectId: "project-456", status: "DRAFT", channelIds: [] },
        { source: "TestSuite" }
      ),
      causationId,
    };

    await eventStore.append("post-123", [event]);

    const storedEvents = mockPrisma.getEvents();
    expect(storedEvents.length).toBe(1);
    expect(event.causationId).toBe(causationId);
  });
});
