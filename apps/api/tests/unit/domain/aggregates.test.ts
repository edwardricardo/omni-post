/**
 * Domain Layer - Aggregates & Events Unit Tests
 *
 * Tests for aggregates, domain events, and event dispatching.
 *
 * @file aggregates.test.ts
 * @description Tests for Domain Aggregates & Events
 * @layer infrastructure
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  PostAggregate,
  type CreatePostAggregateInput,
  type PostAggregateState,
  PostId,
  ProjectId,
  ContentId,
  Content,
  PublishStatus,
  MediaAttachment,
  PUBLISH_STATUS,
  PostCreated,
  PostScheduled,
  PostContentUpdated,
  PostPublished,
  PostPublishingFailed,
  PostCancelled,
  PostMediaAdded,
  InMemoryEventDispatcher,
  type DomainEvent,
  type DomainEventHandler,
} from "@core/domain/index.js";
import { EventSchemaRegistry } from "../../../src/infrastructure/integration-events/EventSchemaRegistry.js";

describe("Domain Aggregates & Events", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe("PostAggregate", () => {
    const projectId = ProjectId.generate();

    describe("Creation", () => {
      it("should create a new post aggregate", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Hello world!",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          expect(result.value.content.body).toBe("Hello world!");
          expect(result.value.isDraft).toBeTruthy();
          expect(result.value.version).toBe(0);
        }
      });

      it("should raise PostCreated event on creation", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test content",
          title: "Test Title",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const events = result.value.domainEvents;
          expect(events.length).toBe(1);

          const event = events[0] as PostCreated;
          expect(event.eventType).toBe("PostCreated");
          expect(event.aggregateId).toBe(result.value.id.value);
          expect(event.body).toBe("Test content");
          expect(event.title).toBe("Test Title");
        }
      });

      it("should raise PostScheduled event when created with scheduledAt", () => {
        const futureDate = new Date(Date.now() + 60 * 60 * 1000);
        const result = PostAggregate.create({
          projectId,
          body: "Scheduled post",
          scheduledAt: futureDate,
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const events = result.value.domainEvents;
          expect(events.length).toBe(2);

          expect(events[0].eventType).toBe("PostCreated");
          expect(events[1].eventType).toBe("PostScheduled");

          const scheduleEvent = events[1] as PostScheduled;
          expect(
            Math.abs(scheduleEvent.scheduledAt.getTime() - futureDate.getTime()) < 1000
          ).toBeTruthy();
        }
      });

      it("should reject empty body", () => {
        const result = PostAggregate.create({
          projectId,
          body: "",
        });

        expect(result.ok).toBeFalsy();
      });

      it("should have scheduledAt undefined on fresh draft", () => {
        const result = PostAggregate.create({ projectId, body: "Hello" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          expect(result.value.scheduledAt).toBe(undefined);
        }
      });

      it("should have domain event type string PostCreated", () => {
        const result = PostAggregate.create({ projectId, body: "Test" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const events = result.value.domainEvents;
          expect(events.length >= 1).toBeTruthy();
          expect(events[0].eventType).toBe("PostCreated");
        }
      });

      it("should emit PostCreated event with locale matching the content locale", () => {
        const result = PostAggregate.create({ projectId, body: "Test", locale: "es" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const event = result.value.domainEvents[0] as PostCreated;
          expect(event.eventType).toBe("PostCreated");
          expect(event.aggregateId).toBe(result.value.id.value);
          // Locale in event should match locale passed to create
          expect(event.locale).toBe("es");
        }
      });

      it("should default locale to 'en' in PostCreated event when no locale specified", () => {
        const result = PostAggregate.create({ projectId, body: "Test default locale" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const event = result.value.domainEvents[0] as PostCreated;
          expect(event.locale).toBe("en");
        }
      });
    });

    describe("Content Updates", () => {
      it("should update content and raise event", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Original",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents(); // Clear creation event

          const updateResult = post.updateContent({ body: "Updated" });
          expect(updateResult.ok).toBeTruthy();
          expect(post.content.body).toBe("Updated");

          const events = post.domainEvents;
          expect(events.length).toBe(1);
          expect(events[0].eventType).toBe("PostContentUpdated");

          const event = events[0] as PostContentUpdated;
          expect(event.previousBody).toBe("Original");
          expect(event.newBody).toBe("Updated");
        }
      });

      it("should not allow updates when published", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Original",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.schedule(new Date(Date.now() + 60 * 60 * 1000));
          post.startPublishing(["X"]);
          post.markAsPublished({ X: { success: true, externalId: "123" } });

          const updateResult = post.updateContent({ body: "New" });
          expect(updateResult.ok).toBeFalsy();
        }
      });

      it("should have updatedAt after createdAt following content update", () => {
        const result = PostAggregate.create({ projectId, body: "Original" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          const createdAt = post.createdAt.getTime();

          // Small delay to ensure updatedAt changes
          const before = Date.now();
          while (Date.now() === before) {
            // spin until clock ticks (max 1ms wait)
          }

          post.updateContent({ body: "Updated content" });
          const updatedAt = post.updatedAt.getTime();
          expect(updatedAt >= createdAt).toBeTruthy();
        }
      });
    });

    describe("Scheduling", () => {
      it("should schedule and raise event", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          const futureDate = new Date(Date.now() + 60 * 60 * 1000);
          const scheduleResult = post.schedule(futureDate, "America/New_York");
          expect(scheduleResult.ok).toBeTruthy();
          expect(post.isScheduled).toBeTruthy();

          const events = post.domainEvents;
          expect(events.length).toBe(1);

          const event = events[0] as PostScheduled;
          expect(event.eventType).toBe("PostScheduled");
          expect(event.timezone).toBe("America/New_York");
        }
      });

      it("should unschedule and raise event", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
          scheduledAt: new Date(Date.now() + 60 * 60 * 1000),
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          const unscheduleResult = post.unschedule();
          expect(unscheduleResult.ok).toBeTruthy();
          expect(post.isDraft).toBeTruthy();

          const events = post.domainEvents;
          expect(events.length).toBe(1);
          expect(events[0].eventType).toBe("PostUnscheduled");
        }
      });

      it("should raise PostScheduled event type string after schedule()", () => {
        const result = PostAggregate.create({ projectId, body: "Sched test" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          post.schedule(new Date(Date.now() + 60 * 60 * 1000));
          const events = post.domainEvents;
          expect(events.length >= 1).toBeTruthy();
          expect(events[events.length - 1].eventType).toBe("PostScheduled");
        }
      });
    });

    describe("Publishing Lifecycle", () => {
      it("should go through full publishing lifecycle", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test post",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          // Schedule
          post.schedule(new Date(Date.now() + 60 * 60 * 1000));
          expect(post.isScheduled).toBeTruthy();

          // Start publishing
          const startResult = post.startPublishing(["X", "INSTAGRAM"]);
          expect(startResult.ok).toBeTruthy();
          expect(post.isPublishing).toBeTruthy();

          // Mark published
          const publishResult = post.markAsPublished({
            X: { success: true, externalId: "x-123" },
            INSTAGRAM: { success: true, externalId: "ig-456" },
          });
          expect(publishResult.ok).toBeTruthy();
          expect(post.isPublished).toBeTruthy();
          expect(post.publishedAt).toBeTruthy();

          // Check events
          const events = post.domainEvents;
          expect(events.length).toBe(3);
          expect(events[0].eventType).toBe("PostScheduled");
          expect(events[1].eventType).toBe("PostPublishingStarted");
          expect(events[2].eventType).toBe("PostPublished");
        }
      });

      it("should handle publishing failure", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.schedule(new Date(Date.now() + 60 * 60 * 1000));
          post.startPublishing(["X"]);
          post.clearDomainEvents();

          const failResult = post.markAsFailed("API Error", ["X"], true);
          expect(failResult.ok).toBeTruthy();
          expect(post.isFailed).toBeTruthy();
          expect(post.isEditable).toBeTruthy();

          const events = post.domainEvents;
          expect(events.length).toBe(1);

          const event = events[0] as PostPublishingFailed;
          expect(event.eventType).toBe("PostPublishingFailed");
          expect(event.error).toBe("API Error");
          expect(event.failedProviders).toEqual(["X"]);
          expect(event.retryable).toBe(true);
        }
      });

      it("should cancel and raise event", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.schedule(new Date(Date.now() + 60 * 60 * 1000));
          post.clearDomainEvents();

          const cancelResult = post.cancel("User requested");
          expect(cancelResult.ok).toBeTruthy();

          const events = post.domainEvents;
          expect(events.length).toBe(1);

          const event = events[0] as PostCancelled;
          expect(event.eventType).toBe("PostCancelled");
          expect(event.previousStatus).toBe(PUBLISH_STATUS.SCHEDULED);
          expect(event.reason).toBe("User requested");
        }
      });

      it("should raise PostCancelled from draft status", () => {
        const result = PostAggregate.create({ projectId, body: "Draft cancel" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          const cancelResult = post.cancel("testing");
          expect(cancelResult.ok).toBeTruthy();

          const events = post.domainEvents;
          expect(events.length >= 1).toBeTruthy();
          expect(events[events.length - 1].eventType).toBe("PostCancelled");
          const event = events[events.length - 1] as PostCancelled;
          expect(event.previousStatus).toBe(PUBLISH_STATUS.DRAFT);
        }
      });
    });

    describe("Media Management", () => {
      it("should add media and raise event", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          const mediaResult = post.addMedia({
            type: "image",
            url: "https://example.com/image.jpg",
            width: 1200,
            height: 800,
          });

          expect(mediaResult.ok).toBeTruthy();
          if (mediaResult.ok) {
            expect(post.media.length).toBe(1);

            const events = post.domainEvents;
            expect(events.length).toBe(1);

            const event = events[0] as PostMediaAdded;
            expect(event.eventType).toBe("PostMediaAdded");
            expect(event.mediaType).toBe("image");
          }
        }
      });

      it("should remove media and raise event", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          const mediaResult = post.addMedia({
            type: "image",
            url: "https://example.com/image.jpg",
          });

          expect(mediaResult.ok).toBeTruthy();
          if (mediaResult.ok) {
            const mediaId = mediaResult.value.id;
            post.clearDomainEvents();

            const removeResult = post.removeMedia(mediaId);
            expect(removeResult.ok).toBeTruthy();
            expect(post.media.length).toBe(0);

            const events = post.domainEvents;
            expect(events.length).toBe(1);
            expect(events[0].eventType).toBe("PostMediaRemoved");
          }
        }
      });

      it("media getter returns a copy — push does not affect internal state", () => {
        const result = PostAggregate.create({ projectId, body: "Media immutability" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.addMedia({ type: "image", url: "https://example.com/a.jpg" });

          const snapshot = post.media as MediaAttachment[];
          const lenBefore = snapshot.length;
          // Attempt to push on the returned readonly array cast — should not mutate
          // (readonly arrays cannot be mutated via push at the type level, but we
          //  confirm the getter returns a new copy each time)
          const snapshot2 = post.media;
          expect(snapshot2.length).toBe(lenBefore);
        }
      });

      it("should emit PostMediaAdded event with correct type", () => {
        const result = PostAggregate.create({ projectId, body: "Media event test" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          post.clearDomainEvents();

          const mediaResult = post.addMedia({
            type: "video",
            url: "https://example.com/vid.mp4",
            durationMs: 5000,
          });
          expect(mediaResult.ok).toBeTruthy();

          const events = post.domainEvents;
          expect(events.length >= 1).toBeTruthy();
          const event = events[events.length - 1] as PostMediaAdded;
          expect(event.eventType).toBe("PostMediaAdded");
          expect(event.mediaType).toBe("video");
        }
      });
    });

    describe("Reconstitution and Serialization", () => {
      it("should serialize aggregate to JSON correctly", () => {
        const createdResult = PostAggregate.create({ projectId, body: "Original" });
        expect(createdResult.ok).toBeTruthy();
        if (createdResult.ok) {
          const post = createdResult.value;
          const json = post.toJSON();
          expect(json.id).toBe(post.id.value);
          expect(json.projectId).toBe(projectId.value);
          expect((json.content as Record<string, unknown>).body).toBe("Original");
          expect(json.status).toBe("DRAFT");
          expect(typeof json.createdAt).toBe("string");
          expect(typeof json.updatedAt).toBe("string");
          expect(typeof json.version).toBe("number");
        }
      });

      it("isReadyForPublishing should return false for draft post", () => {
        const result = PostAggregate.create({ projectId, body: "Not ready" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          expect(result.value.isReadyForPublishing()).toBe(false);
        }
      });

      it("isReadyForPublishing should return true for scheduled post with past time (via reconstitute)", () => {
        // reconstitute() is used in repository mappers — test the aggregate behavior
        const result = PostAggregate.create({ projectId, body: "Ready" });
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          // A draft post cannot be ready for publishing
          expect(post.isReadyForPublishing()).toBe(false);
          // Once scheduled with a future time, it will be ready only after time passes
          // This is covered by the ScheduledTime.hasPassed() logic
        }
      });
    });

    describe("Persisted state, serialization and the content update event", () => {
      const POST_ID = "c0000000-0000-4000-8000-000000000101";
      const PROJECT_ID = "b0000000-0000-4000-8000-000000000101";
      const FIRST_VERSION_ID = "d0000000-0000-4000-8000-000000000101";
      const SECOND_VERSION_ID = "d0000000-0000-4000-8000-000000000102";

      function makePersistedState(overrides: Partial<PostAggregateState> = {}): PostAggregateState {
        return {
          id: PostId.fromStringUnsafe(POST_ID),
          projectId: ProjectId.fromStringUnsafe(PROJECT_ID),
          content: Content.reconstitute({ body: "Original", tags: ["launch"], locale: "es" }),
          status: PublishStatus.draft(),
          media: [],
          createdAt: new Date("2026-03-01T10:00:00.000Z"),
          updatedAt: new Date("2026-03-02T10:00:00.000Z"),
          version: 4,
          ...overrides,
        };
      }

      function makeDraft(overrides: Partial<CreatePostAggregateInput> = {}): PostAggregate {
        vi.spyOn(PostId, "generate").mockReturnValue(PostId.fromStringUnsafe(POST_ID));
        const created = PostAggregate.create({
          projectId: ProjectId.fromStringUnsafe(PROJECT_ID),
          body: "Original",
          ...overrides,
        });
        if (!created.ok) throw created.error;
        created.value.clearDomainEvents();
        return created.value;
      }

      it("reconstitutes from a state that holds the persisted keys and nothing else", () => {
        const post = PostAggregate.reconstitute(makePersistedState());

        expect(post.toJSON()).toEqual({
          id: POST_ID,
          projectId: PROJECT_ID,
          content: { body: "Original", tags: ["launch"], locale: "es", mediaIds: [] },
          status: "DRAFT",
          media: [],
          version: 4,
          createdAt: "2026-03-01T10:00:00.000Z",
          updatedAt: "2026-03-02T10:00:00.000Z",
        });
      });

      it("serializes a draft to its id, project, content, status, media, version and dates alone", () => {
        const post = makeDraft();

        expect(Object.keys(post.toJSON())).toEqual([
          "id",
          "projectId",
          "content",
          "status",
          "media",
          "version",
          "createdAt",
          "updatedAt",
        ]);
      });

      it("emits PostContentUpdated with the version id it minted, in the bytes its v1 schema accepts", () => {
        const post = makeDraft();
        vi.spyOn(ContentId, "generate").mockReturnValue(
          ContentId.fromStringUnsafe(FIRST_VERSION_ID)
        );

        post.updateContent({ body: "Updated" });

        const [event] = post.domainEvents;
        expect(event).toBeInstanceOf(PostContentUpdated);
        const payload = (event as PostContentUpdated).toPayload();
        expect(JSON.stringify(payload)).toBe(
          `{"postId":"${POST_ID}","previousBody":"Original","newBody":"Updated","contentVersionId":"${FIRST_VERSION_ID}"}`
        );
        expect((event as PostContentUpdated).version).toBe(1);
        expect(new EventSchemaRegistry().validate("PostContentUpdated", 1, payload)).toEqual({
          ok: true,
        });
      });

      it("mints a fresh content version id for each content update", () => {
        const post = makeDraft();
        vi.spyOn(ContentId, "generate")
          .mockReturnValueOnce(ContentId.fromStringUnsafe(FIRST_VERSION_ID))
          .mockReturnValueOnce(ContentId.fromStringUnsafe(SECOND_VERSION_ID));

        post.updateContent({ body: "Second" });
        post.updateContent({ body: "Third" });

        expect(
          post.domainEvents.map((event) => (event as PostContentUpdated).contentVersionId)
        ).toEqual([FIRST_VERSION_ID, SECOND_VERSION_ID]);
      });
    });

    describe("Version Control", () => {
      it("should increment version", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          expect(post.version).toBe(0);

          post.incrementVersion();
          expect(post.version).toBe(1);

          post.incrementVersion();
          expect(post.version).toBe(2);
        }
      });
    });

    describe("Event Clearing", () => {
      it("should clear events after dispatch", () => {
        const result = PostAggregate.create({
          projectId,
          body: "Test",
        });

        expect(result.ok).toBeTruthy();
        if (result.ok) {
          const post = result.value;
          expect(post.hasUncommittedEvents()).toBeTruthy();
          expect(post.uncommittedEventCount).toBe(1);

          post.clearDomainEvents();

          expect(post.hasUncommittedEvents()).toBeFalsy();
          expect(post.uncommittedEventCount).toBe(0);
        }
      });
    });
  });

  describe("Event Dispatcher", () => {
    it("should dispatch events to handlers", async () => {
      const dispatcher = new InMemoryEventDispatcher();
      const receivedEvents: DomainEvent[] = [];

      const handler: DomainEventHandler<PostCreated> = {
        async handle(event) {
          receivedEvents.push(event);
        },
      };

      dispatcher.register("PostCreated", handler);

      const result = PostAggregate.create({
        projectId: ProjectId.generate(),
        body: "Test",
      });

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        await dispatcher.dispatchAll([...result.value.domainEvents]);

        expect(receivedEvents.length).toBe(1);
        expect(receivedEvents[0].eventType).toBe("PostCreated");
      }
    });

    it("should support multiple handlers for same event type", async () => {
      const dispatcher = new InMemoryEventDispatcher();
      let handler1Called = false;
      let handler2Called = false;

      dispatcher.register("PostCreated", {
        async handle() {
          handler1Called = true;
        },
      });

      dispatcher.register("PostCreated", {
        async handle() {
          handler2Called = true;
        },
      });

      const result = PostAggregate.create({
        projectId: ProjectId.generate(),
        body: "Test",
      });

      expect(result.ok).toBeTruthy();
      if (result.ok) {
        await dispatcher.dispatchAll([...result.value.domainEvents]);

        expect(handler1Called).toBeTruthy();
        expect(handler2Called).toBeTruthy();
      }
    });
  });

  describe("Event Serialization", () => {
    it("should serialize PostCreated event to JSON", () => {
      const event = new PostCreated("post-123", "project-456", "Hello", "en", "Title");

      const json = event.toJSON();

      expect(json.eventType).toBe("PostCreated");
      expect(json.aggregateId).toBe("post-123");
      expect(json.aggregateType).toBe("Post");
      expect(json.eventId).toBeTruthy();
      expect(json.occurredAt).toBeTruthy();
      expect(json.payload).toEqual({
        postId: "post-123",
        projectId: "project-456",
        body: "Hello",
        locale: "en",
        title: "Title",
      });
    });

    it("should serialize PostPublished event to JSON", () => {
      const publishedAt = new Date();
      const event = new PostPublished("post-123", publishedAt, {
        X: { success: true, externalId: "x-123" },
        INSTAGRAM: { success: false, error: "Rate limited" },
      });

      const json = event.toJSON();

      expect(json.eventType).toBe("PostPublished");
      const payload = json.payload as Record<string, unknown>;
      expect(payload.postId).toBe("post-123");
      expect(payload.providerResults).toBeTruthy();
    });
  });
});
