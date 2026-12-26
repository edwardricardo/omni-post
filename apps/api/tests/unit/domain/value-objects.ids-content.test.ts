/**
 * @file value-objects.ids-content.test.ts
 * @description Tests for Domain Value Objects
 * @layer infrastructure
 */
import { describe, it, expect } from "vitest";
import {
  PostId,
  ContentId,
  MediaId,
  TrackedLinkId,
  LinkClickId,
  Content,
  PublishStatus,
  PUBLISH_STATUS,
} from "./value-objects.fixtures.js";
import type { PublishStatusValue } from "@core/domain/index.js";

/** A status built through `fromString`, the factory the production reads use. */
function statusOf(value: PublishStatusValue): PublishStatus {
  const result = PublishStatus.fromString(value);
  if (!result.ok) throw new Error(`fixture status ${value} must build`);
  return result.value;
}

describe("Domain Value Objects", () => {
  describe("Entity Identifiers", () => {
    describe("PostId", () => {
      it("should generate a new PostId", () => {
        const postId = PostId.generate();
        expect(postId).toBeTruthy();
        expect(postId.value.length === 36).toBeTruthy();
      });

      it("should create PostId from valid UUID string", () => {
        const uuid = "123e4567-e89b-42d3-a456-426614174000";
        const result = PostId.fromString(uuid);
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          expect(result.value.value).toBe(uuid);
        }
      });

      it("should reject invalid UUID string", () => {
        const result = PostId.fromString("invalid-id");
        expect(result.ok).toBeFalsy();
      });

      it("should reject empty string", () => {
        const result = PostId.fromString("");
        expect(result.ok).toBeFalsy();
      });

      it("should check equality correctly", () => {
        const uuid = "123e4567-e89b-42d3-a456-426614174000";
        const id1 = PostId.fromStringUnsafe(uuid);
        const id2 = PostId.fromStringUnsafe(uuid);
        const id3 = PostId.generate();

        expect(id1.equals(id2)).toBeTruthy();
        expect(id1.equals(id3)).toBeFalsy();
      });

      it("should reject UUID with version nibble != 4 (version 3)", () => {
        const uuidV3 = "123e4567-e89b-32d3-a456-426614174000";
        const result = PostId.fromString(uuidV3);
        expect(result.ok).toBeFalsy();
      });

      it("should reject UUID with invalid variant nibble", () => {
        const uuidBadVariant = "123e4567-e89b-42d3-c456-426614174000";
        const result = PostId.fromString(uuidBadVariant);
        expect(result.ok).toBeFalsy();
      });

      it("should reject whitespace-only string", () => {
        const result = PostId.fromString("   ");
        expect(result.ok).toBeFalsy();
      });

      it("should return uuid via toString()", () => {
        const uuid = "123e4567-e89b-42d3-a456-426614174000";
        const id = PostId.fromStringUnsafe(uuid);
        expect(id.toString()).toBe(uuid);
      });

      it("should have non-empty error message for empty id", () => {
        const result = PostId.fromString("");
        expect(result.ok).toBeFalsy();
        if (!result.ok) {
          expect(result.error.message.length > 0).toBeTruthy();
        }
      });
    });

    describe("ContentId", () => {
      it("should generate a new ContentId", () => {
        const id = ContentId.generate();
        expect(id).toBeTruthy();
        expect(id.value.length).toBe(36);
      });
    });

    describe("MediaId", () => {
      it("should generate a new MediaId", () => {
        const id = MediaId.generate();
        expect(id).toBeTruthy();
        expect(id.value.length).toBe(36);
      });
    });

    describe("TrackedLinkId", () => {
      it("should generate a new TrackedLinkId", () => {
        const id = TrackedLinkId.generate();
        expect(id).toBeTruthy();
        expect(id.value.length).toBe(36);
      });

      it("should reject invalid UUID in TrackedLinkId", () => {
        const result = TrackedLinkId.fromString("bad-id");
        expect(result.ok).toBeFalsy();
      });
    });

    describe("LinkClickId", () => {
      it("should generate a new LinkClickId", () => {
        const id = LinkClickId.generate();
        expect(id).toBeTruthy();
        expect(id.value.length).toBe(36);
      });
    });
  }); // Entity Identifiers

  describe("PublishStatus", () => {
    it("should create a draft status", () => {
      const status = PublishStatus.draft();
      expect(status.value).toBe(PUBLISH_STATUS.DRAFT);
    });

    it("should create from string", () => {
      const result = PublishStatus.fromString("scheduled");
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.value).toBe(PUBLISH_STATUS.SCHEDULED);
      }
    });

    it("should reject invalid status string", () => {
      const result = PublishStatus.fromString("invalid");
      expect(result.ok).toBeFalsy();
    });

    it("should allow valid state transitions", () => {
      const draft = PublishStatus.draft();
      expect(draft.canTransitionTo(PUBLISH_STATUS.SCHEDULED)).toBeTruthy();
      expect(draft.canTransitionTo(PUBLISH_STATUS.PUBLISHING)).toBeTruthy();
    });

    it("should reject invalid state transitions", () => {
      const published = statusOf(PUBLISH_STATUS.PUBLISHED);
      expect(published.canTransitionTo(PUBLISH_STATUS.DRAFT)).toBeFalsy();
      expect(
        Object.values(PUBLISH_STATUS).filter((target) => published.canTransitionTo(target))
      ).toEqual([]);
    });

    it("should transition to valid status", () => {
      const draft = PublishStatus.draft();
      const result = draft.transitionTo(PUBLISH_STATUS.SCHEDULED);
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.value).toBe(PUBLISH_STATUS.SCHEDULED);
      }
    });

    it("should identify editable statuses", () => {
      expect(PublishStatus.draft().isEditable()).toBeTruthy();
      expect(statusOf(PUBLISH_STATUS.FAILED).isEditable()).toBeTruthy();
      expect(statusOf(PUBLISH_STATUS.PUBLISHED).isEditable()).toBeFalsy();
      expect(statusOf(PUBLISH_STATUS.PUBLISHING).isEditable()).toBeFalsy();
    });
  }); // PublishStatus

  describe("Content", () => {
    it("should create content with valid body", () => {
      const result = Content.create({ body: "Hello world" });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.body).toBe("Hello world");
        expect(result.value.locale).toBe("en");
      }
    });

    it("should reject empty body", () => {
      const result = Content.create({ body: "" });
      expect(result.ok).toBeFalsy();
    });

    it("should create content with all properties", () => {
      const result = Content.create({
        body: "Hello world",
        title: "My Title",
        summary: "A summary",
        tags: ["tag1", "tag2"],
        locale: "en",
      });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.title).toBe("My Title");
        expect(result.value.summary).toBe("A summary");
        expect([...result.value.tags]).toEqual(["tag1", "tag2"]);
        expect(result.value.locale).toBe("en");
      }
    });

    it("should deduplicate tags", () => {
      const result = Content.create({
        body: "Hello",
        tags: ["tag1", "tag1", "tag2"],
      });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect([...result.value.tags]).toEqual(["tag1", "tag2"]);
      }
    });

    it("should be immutable - withBody returns new instance", () => {
      const content1 = Content.create({ body: "Original" });
      expect(content1.ok).toBeTruthy();
      if (content1.ok) {
        const result = content1.value.withBody("Updated");
        expect(result.ok).toBeTruthy();
        if (result.ok) {
          expect(content1.value.body).toBe("Original");
          expect(result.value.body).toBe("Updated");
        }
      }
    });

    it("should reject whitespace-only body", () => {
      const result = Content.create({ body: "   " });
      expect(result.ok).toBeFalsy();
    });

    it("should filter empty and whitespace-only tags", () => {
      const result = Content.create({ body: "Hello", tags: ["", " ", "tag1"] });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect([...result.value.tags]).toEqual(["tag1"]);
      }
    });

    it("should preserve original title after withTitle", () => {
      const result = Content.create({ body: "Body", title: "Original" });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        const updated = result.value.withTitle("New Title");
        expect(result.value.title).toBe("Original");
        expect(updated.title).toBe("New Title");
      }
    });

    it("should preserve original tags after withTags", () => {
      const result = Content.create({ body: "Body", tags: ["old"] });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        const updated = result.value.withTags(["new"]);
        expect([...result.value.tags]).toEqual(["old"]);
        expect([...updated.tags]).toEqual(["new"]);
      }
    });

    it("should be equal when body, title, tags, locale are identical", () => {
      const r1 = Content.create({ body: "Same body", tags: ["tag1"], locale: "en" });
      const r2 = Content.create({ body: "Same body", tags: ["tag1"], locale: "en" });
      expect(r1.ok && r2.ok).toBeTruthy();
      if (r1.ok && r2.ok) {
        expect(r1.value.equals(r2.value)).toBeTruthy();
      }
    });

    it("should not be equal when bodies differ", () => {
      const r1 = Content.create({ body: "Body A" });
      const r2 = Content.create({ body: "Body B" });
      expect(r1.ok && r2.ok).toBeTruthy();
      if (r1.ok && r2.ok) {
        expect(r1.value.equals(r2.value)).toBeFalsy();
      }
    });

    it("should include 'body' in empty body error message", () => {
      const result = Content.create({ body: "" });
      expect(result.ok).toBeFalsy();
      if (!result.ok) {
        expect(result.error.message.toLowerCase().includes("body")).toBeTruthy();
      }
    });

    it("reconstitute should bypass empty body validation (for DB data)", () => {
      // reconstitute() is for trusted data from persistence, bypasses create() validation
      const content = Content.reconstitute({
        body: "Reconstituted body",
        title: "Title",
        tags: ["tag1"],
        locale: "en",
      });
      expect(content.body).toBe("Reconstituted body");
      expect(content.title).toBe("Title");
      expect([...content.tags]).toEqual(["tag1"]);
      expect(content.locale).toBe("en");
    });

    it("reconstitute should deduplicate and filter tags", () => {
      const content = Content.reconstitute({
        body: "Body",
        tags: ["tag1", "tag1", " ", "tag2"],
        locale: "en",
      });
      expect([...content.tags]).toEqual(["tag1", "tag2"]);
    });

    it("Content.create should trim leading/trailing whitespace from body", () => {
      const result = Content.create({ body: "  Hello world  " });
      expect(result.ok).toBeTruthy();
      if (result.ok) {
        expect(result.value.body).toBe("Hello world");
      }
    });
  }); // Content
}); // Domain Value Objects
