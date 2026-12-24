/**
 * Infrastructure Layer - Prisma Post Repository Unit Tests
 *
 * Tests for the PrismaPostRepository implementation.
 *
 * @file PrismaPostRepository.integration.test.ts
 * @description Tests for PrismaPostRepository
 * @layer infrastructure
 */

import { describe, it, before, after } from "node:test";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { PrismaPostRepository, PostAggregateMapper } from "@adapters/db-prisma";
import { ambientTenantContextProvider } from "../../../src/security/tenantContext.js";
import { PostAggregate, PostId, ProjectId } from "@core/domain/index.js";
import { createSeedPrismaClient } from "../helpers/seedPrismaClient.js";

/**
 * Fixture AND subject channel: the suite proves the repository's persistence shape. Its
 * tenant behaviour is proved on the application role by `postReadOwnership` and
 * `postDeleteOwnership` in the `integration:tenant-isolation` batch.
 */
const prisma = createSeedPrismaClient();

describe("PrismaPostRepository", () => {
  let repository: PrismaPostRepository;
  let testProjectId: string;
  let testAccountId: string;
  const createdPostIds: string[] = [];
  /** Extra projects an individual arm seeds so it can assert an exact population. */
  const extraProjectIds: string[] = [];
  /** Extra accounts an individual arm seeds so it can assert across a tenant boundary. */
  const extraAccountIds: string[] = [];

  before(async () => {
    repository = new PrismaPostRepository(prisma, undefined, ambientTenantContextProvider);

    // Create test account and project
    const uniqueSuffix = Date.now();
    testAccountId = `test-account-${uniqueSuffix}`;
    testProjectId = `test-project-${uniqueSuffix}`;

    await prisma.account.create({
      data: {
        id: testAccountId,
        email: `test-repo-${uniqueSuffix}@example.com`,
        name: "Test Account",
      },
    });

    await prisma.project.create({
      data: {
        id: testProjectId,
        name: `Test Project ${uniqueSuffix}`,
        accountId: testAccountId,
        locale: "en",
      },
    });
  });

  after(async () => {
    // Cleanup: Delete all posts for the test project (cascading related records first)
    // This covers posts tracked in createdPostIds AND any created by bulk operations
    const projectIds = [testProjectId, ...extraProjectIds];
    try {
      // Find all post IDs belonging to the test projects
      const projectPosts = await prisma.post.findMany({
        where: { projectId: { in: projectIds } },
        select: { id: true },
      });
      const allPostIds = projectPosts.map((p) => p.id);

      if (allPostIds.length > 0) {
        await prisma.publishLog.deleteMany({ where: { postId: { in: allPostIds } } });
        await prisma.postContent.deleteMany({ where: { postId: { in: allPostIds } } });
        await prisma.postMedia.deleteMany({ where: { postId: { in: allPostIds } } });
        await prisma.post.deleteMany({ where: { id: { in: allPostIds } } });
      }
    } catch {
      // Ignore cleanup failures
    }

    // Delete test projects and accounts
    try {
      await prisma.project.deleteMany({ where: { id: { in: projectIds } } });
      await prisma.account.deleteMany({
        where: { id: { in: [testAccountId, ...extraAccountIds] } },
      });
    } catch {
      // Ignore if already deleted
    }

    await prisma.$disconnect();
  });

  describe("save and findById", () => {
    it("should create a new post and retrieve it", async () => {
      const projectId = ProjectId.fromStringUnsafe(testProjectId);
      const result = PostAggregate.create({
        projectId,
        body: "Test post body",
        title: "Test Title",
        tags: ["test", "unit"],
      });

      assert.ok(result.ok);
      if (!result.ok) return;

      const aggregate = result.value;
      createdPostIds.push(aggregate.id.value);

      // Save the aggregate
      const saveResult = await repository.save(aggregate);
      assert.ok(saveResult.ok);

      // Retrieve it
      const findResult = await repository.findById(aggregate.id);
      assert.ok(findResult.ok);

      if (findResult.ok) {
        assert.equal(findResult.value.id.value, aggregate.id.value);
        assert.equal(findResult.value.content.body, "Test post body");
        assert.equal(findResult.value.content.title, "Test Title");
        assert.deepEqual([...findResult.value.content.tags], ["test", "unit"]);
        assert.ok(findResult.value.isDraft);
      }
    });

    it("should update an existing post", async () => {
      const projectId = ProjectId.fromStringUnsafe(testProjectId);
      const result = PostAggregate.create({
        projectId,
        body: "Original body",
      });

      assert.ok(result.ok);
      if (!result.ok) return;

      const aggregate = result.value;
      createdPostIds.push(aggregate.id.value);

      // Save initially
      await repository.save(aggregate);

      // Update content
      aggregate.updateContent({ body: "Updated body" });

      // Save again
      const updateResult = await repository.save(aggregate);
      assert.ok(updateResult.ok);

      // Retrieve and verify
      const findResult = await repository.findById(aggregate.id);
      assert.ok(findResult.ok);

      if (findResult.ok) {
        assert.equal(findResult.value.content.body, "Updated body");
      }
    });

    it("should return error for non-existent post", async () => {
      const nonExistentId = PostId.generate();
      const result = await repository.findById(nonExistentId);

      assert.ok(!result.ok);
      if (!result.ok) {
        assert.equal(result.error.name, "EntityNotFoundError");
      }
    });
  });

  describe("exists", () => {
    it("should return false for non-existent post", async () => {
      const nonExistentId = PostId.generate();
      const exists = await repository.exists(nonExistentId);
      assert.ok(!exists);
    });
  });

  describe("delete", () => {
    it("should delete an existing post", async () => {
      const projectId = ProjectId.fromStringUnsafe(testProjectId);
      const result = PostAggregate.create({
        projectId,
        body: "Test delete",
      });

      assert.ok(result.ok);
      if (!result.ok) return;

      const aggregate = result.value;
      await repository.save(aggregate);

      // Verify exists
      assert.ok(await repository.exists(aggregate.id));

      // Delete
      const deleteResult = await repository.delete(aggregate.id);
      assert.ok(deleteResult.ok);

      // Verify no longer exists
      assert.ok(!(await repository.exists(aggregate.id)));
    });

    it("should return error when deleting non-existent post", async () => {
      const nonExistentId = PostId.generate();
      const result = await repository.delete(nonExistentId);

      assert.ok(!result.ok);
      if (!result.ok) {
        assert.equal(result.error.name, "EntityNotFoundError");
      }
    });
  });
});

describe("PostAggregateMapper", () => {
  describe("toDomain", () => {
    it("should map Prisma post to domain aggregate", () => {
      const prismaPost = {
        id: "test-id-123",
        projectId: "project-123",
        status: "DRAFT",
        scheduledAt: null,
        publishedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        contents: [
          {
            id: "content-1",
            postId: "test-id-123",
            locale: "en",
            title: "Test Title",
            summary: null,
            body: "Test body",
            tags: ["tag1", "tag2"],
            revision: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        media: [],
        contentVersions: [],
      };

      const aggregate = PostAggregateMapper.toDomain(prismaPost);

      assert.equal(aggregate.id.value, "test-id-123");
      assert.equal(aggregate.projectId.value, "project-123");
      assert.equal(aggregate.content.body, "Test body");
      assert.equal(aggregate.content.title, "Test Title");
      assert.ok(aggregate.isDraft);
    });

    it("should map scheduled post with past date", () => {
      const pastDate = new Date(Date.now() - 60 * 60 * 1000); // 1 hour ago

      const prismaPost = {
        id: "test-id-456",
        projectId: "project-456",
        status: "SCHEDULED",
        scheduledAt: pastDate,
        publishedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        contents: [
          {
            id: "content-2",
            postId: "test-id-456",
            locale: "es",
            title: null,
            summary: null,
            body: "Scheduled content",
            tags: [],
            revision: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        media: [],
        contentVersions: [],
      };

      const aggregate = PostAggregateMapper.toDomain(prismaPost);

      assert.equal(aggregate.id.value, "test-id-456");
      assert.ok(aggregate.isScheduled);
      assert.ok(aggregate.scheduledAt);
    });

    it("should map post with media", () => {
      const prismaPost = {
        id: "test-id-789",
        projectId: "project-789",
        status: "DRAFT",
        scheduledAt: null,
        publishedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        contents: [
          {
            id: "content-3",
            postId: "test-id-789",
            locale: "en",
            title: null,
            summary: null,
            body: "Post with media",
            tags: [],
            revision: 1,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        media: [
          {
            id: "media-1",
            postId: "test-id-789",
            type: "image" as const,
            url: "https://example.com/image.jpg",
            width: 1200,
            height: 800,
            durationMs: null,
            alt: "Test image",
            hash: null,
            createdAt: new Date(),
          },
        ],
        contentVersions: [],
      };

      const aggregate = PostAggregateMapper.toDomain(prismaPost);

      assert.equal(aggregate.media.length, 1);
      assert.equal(aggregate.media[0]?.type, "image");
      assert.equal(aggregate.media[0]?.url, "https://example.com/image.jpg");
    });
  });

  describe("toPrismaCreate", () => {
    it("should map aggregate to Prisma create input", () => {
      const projectId = ProjectId.fromStringUnsafe(randomUUID());
      const result = PostAggregate.create({
        projectId,
        body: "Test content",
        title: "Test Title",
        tags: ["tag1"],
      });

      assert.ok(result.ok);
      if (!result.ok) return;

      const data = PostAggregateMapper.toPrismaCreate(result.value);

      assert.equal(data.post.id, result.value.id.value);
      assert.equal(data.post.projectId, projectId.value);
      assert.equal(data.post.status, "DRAFT");
      assert.equal(data.content.body, "Test content");
      assert.equal(data.content.title, "Test Title");
      assert.deepEqual(data.content.tags, ["tag1"]);
    });
  });

  describe("toReadModel", () => {
    it("should map aggregate to read model", () => {
      const projectId = ProjectId.fromStringUnsafe(randomUUID());
      const result = PostAggregate.create({
        projectId,
        body: "Read model test",
        title: "Read Title",
        tags: ["read", "model"],
      });

      assert.ok(result.ok);
      if (!result.ok) return;

      const readModel = PostAggregateMapper.toReadModel(result.value);

      assert.equal(readModel.id, result.value.id.value);
      assert.equal(readModel.projectId, projectId.value);
      assert.equal(readModel.body, "Read model test");
      assert.equal(readModel.title, "Read Title");
      assert.equal(readModel.status, "DRAFT");
      assert.equal(readModel.mediaCount, 0);
    });
  });
});
