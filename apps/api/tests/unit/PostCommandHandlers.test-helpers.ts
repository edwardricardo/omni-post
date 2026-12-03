/**
 * Test Helpers for PostCommandHandlers
 *
 * Provides mock implementations of use cases and repositories
 * for testing CQRS command handlers that delegate to Application Layer.
 *
 * @file PostCommandHandlers.test-helpers.ts
 * @description Test helpers for post command handlers test helpers
 * @layer infrastructure
 */

// Suppress noisy logger output during tests
console.log = () => {};
console.error = () => {};
console.warn = () => {};

import { ok, err, type Result } from "@shared/types";
import { randomUUID } from "crypto";
import type { CreatePostOutput } from "@core/posts/CreatePostUseCase.js";
import type { CompletePostPublishingOutput } from "@core/posts/CompletePostPublishingUseCase.js";
import type { PostDTO } from "@core/posts/GetPostUseCase.js";
import { UseCaseError, USE_CASE_ERRORS } from "@core/application/UseCase.js";
import { EntityNotFoundError } from "@core/domain/index.js";
import type { PostCommandHandlersConfig } from "../../src/cqrs/handlers/PostCommandHandlers.js";
import type { UpdatePostCommand } from "@shared/types/cqrs.js";

// ---------------------------------------------------------------------------
// Stable UUIDs for deterministic tests
// ---------------------------------------------------------------------------

export const TEST_POST_ID = randomUUID();
export const TEST_PROJECT_ID = randomUUID();
export const TEST_CHANNEL_ID_1 = randomUUID();
export const TEST_CHANNEL_ID_2 = randomUUID();

// ---------------------------------------------------------------------------
// Mock Use Cases
// ---------------------------------------------------------------------------

export class MockCreatePostUseCase {
  public executeCalls: unknown[] = [];
  public shouldFail = false;
  public failMessage = "Validation failed";
  public failCode = USE_CASE_ERRORS.VALIDATION_FAILED;

  /**
   * @method execute
   * @description Records the input, then answers the failure set on the double, or a DRAFT post
   *   with the test ids and the input's body.
   * @param input - The input the handler passes to the use case
   * @returns A `UseCaseError` with `failMessage` and `failCode` when `shouldFail` is set,
   *   otherwise the created post
   */
  async execute(input: unknown): Promise<Result<CreatePostOutput, UseCaseError>> {
    this.executeCalls.push(input);
    if (this.shouldFail) {
      return err(new UseCaseError(this.failMessage, this.failCode));
    }
    const now = new Date();
    return ok({
      id: TEST_POST_ID,
      projectId: TEST_PROJECT_ID,
      body: (input as Record<string, string>).body ?? "Test body",
      tags: [],
      locale: "en",
      status: "DRAFT",
      createdAt: now,
    });
  }
}

export class MockUpdatePostUseCase {
  public executeCalls: unknown[] = [];
  public shouldFail = false;
  public failMessage = "Post not found";
  public failCode = USE_CASE_ERRORS.NOT_FOUND;

  /**
   * @method execute
   * @description Records the input, then answers the failure set on the double, or a DRAFT post
   *   carrying the input's id, body and tags.
   * @param input - The input the handler passes to the use case
   * @returns A `UseCaseError` with `failMessage` and `failCode` when `shouldFail` is set,
   *   otherwise the updated post
   */
  async execute(input: unknown): Promise<Result<PostDTO, UseCaseError>> {
    this.executeCalls.push(input);
    if (this.shouldFail) {
      return err(new UseCaseError(this.failMessage, this.failCode));
    }
    const now = new Date();
    return ok({
      id: (input as Record<string, string>).postId ?? TEST_POST_ID,
      projectId: TEST_PROJECT_ID,
      body: (input as Record<string, string>).body ?? "Updated body",
      tags: (input as Record<string, string[]>).tags ?? [],
      locale: "en",
      status: "DRAFT",
      mediaCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  }
}

export class MockDeletePostUseCase {
  public executeCalls: unknown[] = [];
  public shouldFail = false;
  public failMessage = "Post not found";
  public failCode = USE_CASE_ERRORS.NOT_FOUND;

  /**
   * @method execute
   * @description Records the input, then answers the failure set on the double, or success.
   * @param input - The input the handler passes to the use case
   * @returns A `UseCaseError` with `failMessage` and `failCode` when `shouldFail` is set,
   *   otherwise an empty success
   */
  async execute(input: unknown): Promise<Result<void, UseCaseError>> {
    this.executeCalls.push(input);
    if (this.shouldFail) {
      return err(new UseCaseError(this.failMessage, this.failCode));
    }
    return ok(undefined);
  }
}

/**
 * Double for the promotion writer. `applied` and `version` are settable per
 * test because the handler's whole job is to report what the use case decided —
 * a double that always answers the same thing could not tell a real version
 * from a constant.
 */
export class MockCompletePostPublishingUseCase {
  public executeCalls: unknown[] = [];
  public shouldFail = false;
  public failMessage = "Promotion refused";
  public failCode = USE_CASE_ERRORS.NOT_IMPLEMENTED;
  public applied = true;
  public version = 1;
  public publishedAt = new Date("2024-01-01T00:00:00.000Z");
  public unresolvedChannelIds: string[] = [];

  /**
   * @method execute
   * @description Records the input, then answers the failure set on the double, or a PUBLISHED
   *   promotion of the input post carrying the double's `applied`, `version`, `publishedAt` and
   *   `unresolvedChannelIds`.
   * @param input - The input the handler passes to the use case
   * @returns A `UseCaseError` with `failMessage` and `failCode` when `shouldFail` is set,
   *   otherwise the promotion
   */
  async execute(input: unknown): Promise<Result<CompletePostPublishingOutput, UseCaseError>> {
    this.executeCalls.push(input);
    if (this.shouldFail) {
      return err(new UseCaseError(this.failMessage, this.failCode));
    }
    return ok({
      postId: (input as Record<string, string>).postId ?? TEST_POST_ID,
      status: "PUBLISHED",
      publishedAt: this.publishedAt,
      version: this.version,
      applied: this.applied,
      unresolvedChannelIds: this.unresolvedChannelIds,
    });
  }
}

// ---------------------------------------------------------------------------
// Mock Repositories
// ---------------------------------------------------------------------------

/**
 * @description Creates a minimal mock PostAggregate-like object that satisfies the
 *   properties accessed by the command handlers.
 * @param overrides - The id, project id, status, media and schedule to use instead of the
 *   DRAFT defaults with the test ids
 * @returns The aggregate double, with status predicates that read the chosen status
 */
export function createMockPostAggregate(overrides?: {
  id?: string;
  projectId?: string;
  status?: string;
  media?: unknown[];
  scheduledAt?: Date;
}) {
  const postId = overrides?.id ?? TEST_POST_ID;
  const projectId = overrides?.projectId ?? TEST_PROJECT_ID;
  const statusVal = overrides?.status ?? "DRAFT";

  return {
    id: { value: postId },
    projectId: { value: projectId },
    content: {
      body: "Test body content",
      title: "Test Title",
      tags: ["tag1"],
    },
    status: {
      value: statusVal,
      isDraft: () => statusVal === "DRAFT",
      isPublished: () => statusVal === "PUBLISHED",
      isCancelled: () => statusVal === "CANCELLED",
    },
    media: overrides?.media ?? [],
    scheduledAt: overrides?.scheduledAt ?? undefined,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

export class MockPostRepository {
  public findByIdCalls: unknown[] = [];
  public shouldFail = false;
  public mockAggregate = createMockPostAggregate();

  /**
   * @method findById
   * @description Records the call and answers the aggregate set on the double.
   * @param _id - The post id the handler asks for
   * @returns `mockAggregate`, or `EntityNotFoundError` when `shouldFail` is set
   */
  async findById(_id: unknown): Promise<Result<unknown, EntityNotFoundError>> {
    this.findByIdCalls.push(_id);
    if (this.shouldFail) {
      return err(new EntityNotFoundError("Post", TEST_POST_ID));
    }
    return ok(this.mockAggregate);
  }

  /**
   * @method save
   * @description Answers success and stores nothing.
   * @returns An empty success
   */
  async save(): Promise<Result<void, Error>> {
    return ok(undefined);
  }

  /**
   * @method delete
   * @description Answers success and deletes nothing.
   * @returns An empty success
   */
  async delete(): Promise<Result<void, EntityNotFoundError>> {
    return ok(undefined);
  }

  /**
   * @method exists
   * @description Answers whether the post exists, which is false while `shouldFail` is set.
   * @returns True unless `shouldFail` is set
   */
  async exists(): Promise<boolean> {
    return !this.shouldFail;
  }
}

/**
 * @description Creates a minimal mock Channel entity that satisfies the properties
 *   accessed by the PublishPostCommandHandler (id.value, provider.type).
 * @param channelId - The channel id
 * @param providerType - The provider type, which also names the channel's handle
 * @returns A CONNECTED channel double in the test project
 */
export function createMockChannel(channelId: string, providerType: string) {
  return {
    id: { value: channelId },
    provider: { type: providerType },
    projectId: { value: TEST_PROJECT_ID },
    handle: `@test-${providerType.toLowerCase()}`,
    status: "CONNECTED",
  };
}

export class MockChannelRepository {
  public findByIdCalls: unknown[] = [];
  public validChannelIds: Map<string, { id: string; provider: string }> = new Map();

  constructor() {
    // Default: both test channels are valid
    this.validChannelIds.set(TEST_CHANNEL_ID_1, {
      id: TEST_CHANNEL_ID_1,
      provider: "X",
    });
    this.validChannelIds.set(TEST_CHANNEL_ID_2, {
      id: TEST_CHANNEL_ID_2,
      provider: "INSTAGRAM",
    });
  }

  /**
   * @method findById
   * @description Records the call and looks the channel id up among `validChannelIds`.
   * @param channelId - The channel id value object, read through its `value`
   * @returns A channel double with the stored provider, or `EntityNotFoundError` when the id is
   *   not valid
   */
  async findById(channelId: unknown): Promise<Result<unknown, EntityNotFoundError>> {
    this.findByIdCalls.push(channelId);
    // Extract string value from ChannelId value object
    const idStr = (channelId as { value: string }).value;
    const entry = this.validChannelIds.get(idStr);
    if (!entry) {
      return err(new EntityNotFoundError("Channel", idStr));
    }
    return ok(createMockChannel(entry.id, entry.provider));
  }

  /**
   * @method findByProjectId
   * @description Answers that the project has no channels.
   * @returns An empty list
   */
  async findByProjectId(): Promise<unknown[]> {
    return [];
  }

  /**
   * @method save
   * @description Answers success and stores nothing.
   * @returns An empty success
   */
  async save(): Promise<Result<void, Error>> {
    return ok(undefined);
  }

  /**
   * @method delete
   * @description Answers success and deletes nothing.
   * @returns An empty success
   */
  async delete(): Promise<Result<void, EntityNotFoundError>> {
    return ok(undefined);
  }

  /**
   * @method hardDelete
   * @description Answers success and deletes nothing.
   * @returns An empty success
   */
  async hardDelete(): Promise<Result<void, EntityNotFoundError>> {
    return ok(undefined);
  }
}

// ---------------------------------------------------------------------------
// Test Config Factory
// ---------------------------------------------------------------------------

export interface TestContext {
  config: PostCommandHandlersConfig;
  createPostUseCase: MockCreatePostUseCase;
  updatePostUseCase: MockUpdatePostUseCase;
  deletePostUseCase: MockDeletePostUseCase;
  completePostPublishingUseCase: MockCompletePostPublishingUseCase;
  postRepository: MockPostRepository;
  channelRepository: MockChannelRepository;
}

/**
 * @description Builds a fresh set of use case and repository doubles and the handler
 *   configuration that wires them.
 * @returns The configuration with each double, so a test can set an answer and read the
 *   recorded calls
 */
export function createTestConfig(): TestContext {
  const createPostUseCase = new MockCreatePostUseCase();
  const updatePostUseCase = new MockUpdatePostUseCase();
  const deletePostUseCase = new MockDeletePostUseCase();
  const completePostPublishingUseCase = new MockCompletePostPublishingUseCase();
  const postRepository = new MockPostRepository();
  const channelRepository = new MockChannelRepository();

  const config: PostCommandHandlersConfig = {
    createPostUseCase:
      createPostUseCase as unknown as PostCommandHandlersConfig["createPostUseCase"],
    updatePostUseCase:
      updatePostUseCase as unknown as PostCommandHandlersConfig["updatePostUseCase"],
    deletePostUseCase:
      deletePostUseCase as unknown as PostCommandHandlersConfig["deletePostUseCase"],
    completePostPublishingUseCase:
      completePostPublishingUseCase as unknown as PostCommandHandlersConfig["completePostPublishingUseCase"],
    postRepository: postRepository as unknown as PostCommandHandlersConfig["postRepository"],
    channelRepository:
      channelRepository as unknown as PostCommandHandlersConfig["channelRepository"],
  };

  return {
    config,
    createPostUseCase,
    updatePostUseCase,
    deletePostUseCase,
    completePostPublishingUseCase,
    postRepository,
    channelRepository,
  };
}

// ---------------------------------------------------------------------------
// Command Builders
// ---------------------------------------------------------------------------

/**
 * @description Builds a `post.create` command for the test post in the test project, in
 *   English, on the first test channel.
 * @param overrides - The command, payload and metadata fields to use instead of the defaults
 * @returns The command
 */
export function buildCreatePostCommand(
  overrides?: Partial<{
    id: string;
    aggregateId: string;
    projectId: string;
    body: string;
    title: string;
    locale: string;
    tags: string[];
    mediaIds: string[];
    channelIds: string[];
    scheduledAt: Date;
    userId: string;
    correlationId: string;
    source: string;
  }>
) {
  return {
    id: overrides?.id ?? `cmd-${Date.now()}`,
    type: "post.create" as const,
    aggregateId: overrides?.aggregateId ?? TEST_POST_ID,
    aggregateType: "Post" as const,
    data: {
      projectId: overrides?.projectId ?? TEST_PROJECT_ID,
      body: overrides?.body ?? "Test post content",
      ...(overrides?.title && { title: overrides.title }),
      locale: overrides?.locale ?? "en",
      ...(overrides?.tags && { tags: overrides.tags }),
      ...(overrides?.mediaIds && { mediaIds: overrides.mediaIds }),
      channelIds: overrides?.channelIds ?? [TEST_CHANNEL_ID_1],
      ...(overrides?.scheduledAt && { scheduledAt: overrides.scheduledAt }),
    },
    metadata: {
      correlationId: overrides?.correlationId ?? "corr-1",
      source: overrides?.source ?? "test",
      ...(overrides?.userId && { userId: overrides.userId }),
    },
    timestamp: new Date(),
  };
}

/**
 * @description Builds a `post.update` command for the test post carrying only the content
 *   fields given. There is deliberately NO `status` override: the contract declares no such
 *   field, so a builder that could produce one would let a positive test treat the
 *   content-update command as a status-transition command. The one test that needs a status
 *   key adds it explicitly at its own call site, where it reads as the violation it is.
 *
 *   `data` is typed as the command's own schema type rather than widened to
 *   `Record<string, unknown>`: a widened `data` would let any key type-check at every call
 *   site at once. The two negative tests widen it themselves, each at its own line.
 * @param overrides - The command, content and metadata fields to use instead of the defaults
 * @returns The command
 */
export function buildUpdatePostCommand(
  overrides?: Partial<{
    id: string;
    aggregateId: string;
    title: string;
    body: string;
    tags: string[];
    mediaIds: string[];
    userId: string;
    correlationId: string;
    source: string;
  }>
) {
  return {
    id: overrides?.id ?? `cmd-${Date.now()}`,
    type: "post.update" as const,
    aggregateId: overrides?.aggregateId ?? TEST_POST_ID,
    aggregateType: "Post" as const,
    data: {
      ...(overrides?.title && { title: overrides.title }),
      ...(overrides?.body && { body: overrides.body }),
      ...(overrides?.tags && { tags: overrides.tags }),
      ...(overrides?.mediaIds && { mediaIds: overrides.mediaIds }),
    } satisfies UpdatePostCommand["data"],
    metadata: {
      correlationId: overrides?.correlationId ?? "corr-1",
      source: overrides?.source ?? "test",
      ...(overrides?.userId && { userId: overrides.userId }),
    },
    timestamp: new Date(),
  };
}

/**
 * @description Builds a `post.delete` command for the test post, with an empty payload.
 * @param overrides - The command and metadata fields to use instead of the defaults
 * @returns The command
 */
export function buildDeletePostCommand(
  overrides?: Partial<{
    id: string;
    aggregateId: string;
    userId: string;
    correlationId: string;
    source: string;
  }>
) {
  return {
    id: overrides?.id ?? `cmd-${Date.now()}`,
    type: "post.delete" as const,
    aggregateId: overrides?.aggregateId ?? TEST_POST_ID,
    aggregateType: "Post" as const,
    data: {},
    metadata: {
      correlationId: overrides?.correlationId ?? "corr-1",
      source: overrides?.source ?? "test",
      ...(overrides?.userId && { userId: overrides.userId }),
    },
    timestamp: new Date(),
  };
}

/**
 * @description Builds a `post.complete-publishing` command for the test post whose outcome,
 *   by default, is one successful publication on the first test channel. Its `data` is typed
 *   as a plain record so a test can add a key the schema refuses.
 * @param overrides - The command fields, the channel outcomes, the expected version and the
 *   metadata fields to use instead of the defaults
 * @returns The command
 */
export function buildCompletePostPublishingCommand(
  overrides?: Partial<{
    id: string;
    aggregateId: string;
    channels: Array<{
      channelId: string;
      success: boolean;
      externalId?: string;
      error?: string;
    }>;
    expectedVersion: number;
    userId: string;
    correlationId: string;
    source: string;
  }>
) {
  return {
    id: overrides?.id ?? `cmd-${Date.now()}`,
    type: "post.complete-publishing" as const,
    aggregateId: overrides?.aggregateId ?? TEST_POST_ID,
    aggregateType: "Post" as const,
    data: {
      outcome: {
        channels: overrides?.channels ?? [{ channelId: TEST_CHANNEL_ID_1, success: true }],
      },
      ...(overrides?.expectedVersion !== undefined && {
        expectedVersion: overrides.expectedVersion,
      }),
    } as Record<string, unknown>,
    metadata: {
      correlationId: overrides?.correlationId ?? "corr-1",
      source: overrides?.source ?? "test",
      ...(overrides?.userId && { userId: overrides.userId }),
    },
    timestamp: new Date(),
  };
}

/**
 * @description Builds a `post.publish` command for the test post on the first test channel
 *   at NORMAL priority.
 * @param overrides - The command, payload and metadata fields to use instead of the defaults
 * @returns The command
 */
export function buildPublishPostCommand(
  overrides?: Partial<{
    id: string;
    aggregateId: string;
    channelIds: string[];
    publishAt: Date;
    priority: "LOW" | "NORMAL" | "HIGH";
    userId: string;
    correlationId: string;
    source: string;
  }>
) {
  return {
    id: overrides?.id ?? `cmd-${Date.now()}`,
    type: "post.publish" as const,
    aggregateId: overrides?.aggregateId ?? TEST_POST_ID,
    aggregateType: "Post" as const,
    data: {
      channelIds: overrides?.channelIds ?? [TEST_CHANNEL_ID_1],
      priority: overrides?.priority ?? ("NORMAL" as const),
      ...(overrides?.publishAt && { publishAt: overrides.publishAt }),
    },
    metadata: {
      correlationId: overrides?.correlationId ?? "corr-1",
      source: overrides?.source ?? "test",
      ...(overrides?.userId && { userId: overrides.userId }),
    },
    timestamp: new Date(),
  };
}
