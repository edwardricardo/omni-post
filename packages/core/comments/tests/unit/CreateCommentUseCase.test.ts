/**
 * @file CreateCommentUseCase.test.ts
 * @description Unit tests for CreateCommentUseCase — validates comment body,
 *   mention extraction, the post and the parent comment it is written on, and persistence.
 * @layer infrastructure
 */

import { describe, it, vi, beforeEach, expect } from "vitest";
import assert from "node:assert/strict";
import { err, ok } from "@shared/types";
import { CreateCommentUseCase } from "../../src/CreateCommentUseCase.js";

const POST_ID = "550e8400-e29b-41d4-a716-446655440001";
const PARENT_ID = "550e8400-e29b-41d4-a716-446655440002";

const makeRepo = () => ({
  save: vi.fn().mockResolvedValue(undefined),
  findById: vi.fn().mockResolvedValue(ok({ id: { value: PARENT_ID } })),
  findByPost: vi.fn(),
  findReplies: vi.fn(),
  countByPost: vi.fn(),
});

const makePostRepo = () => ({
  findById: vi.fn().mockResolvedValue(ok({ id: { value: POST_ID } })),
});

const makeCommand = (overrides: { postId?: string; body?: string; parentId?: string } = {}) => ({
  postId: POST_ID,
  accountId: "account-001",
  authorId: "author-uuid-001",
  body: "Great post!",
  ...overrides,
});

describe("CreateCommentUseCase", () => {
  let repo: ReturnType<typeof makeRepo>;
  let postRepo: ReturnType<typeof makePostRepo>;
  let useCase: CreateCommentUseCase;

  beforeEach(() => {
    vi.clearAllMocks();
    repo = makeRepo();
    postRepo = makePostRepo();
    useCase = new CreateCommentUseCase(repo, postRepo as never);
  });

  it("returns ok with comment id and empty mentions for a plain comment", async () => {
    const result = await useCase.execute(makeCommand());
    assert.ok(result.ok, "Expected ok result");
    assert.ok(result.value.id, "Expected comment id to be present");
    assert.deepEqual(result.value.mentions, []);
  });

  it("returns ok and extracts @mention from comment body", async () => {
    const result = await useCase.execute(makeCommand({ body: "Thanks @john for the feedback!" }));
    assert.ok(result.ok, "Expected ok result");
    assert.deepEqual(result.value.mentions, ["john"]);
  });

  it("returns VALIDATION_FAILED when body is empty", async () => {
    const result = await useCase.execute(makeCommand({ body: "   " }));
    assert.ok(!result.ok, "Expected err result");
    assert.strictEqual(result.error.code, "VALIDATION_FAILED");
  });

  it("returns VALIDATION_FAILED when postId is not a valid UUID", async () => {
    const result = await useCase.execute(makeCommand({ postId: "not-a-uuid" }));

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("returns NOT_FOUND and saves nothing when the post does not exist", async () => {
    postRepo.findById.mockResolvedValue(err(new Error("Post not found")));

    const result = await useCase.execute(makeCommand());

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("returns NOT_FOUND and saves nothing when the Organization has no such parent comment", async () => {
    repo.findById.mockResolvedValue(err(new Error("PostComment not found")));

    const result = await useCase.execute(makeCommand({ parentId: PARENT_ID }));

    expect(result).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(repo.findById).toHaveBeenCalledWith(PARENT_ID, "account-001");
    expect(repo.save).not.toHaveBeenCalled();
  });

  it("returns INTERNAL_ERROR when repository save throws", async () => {
    repo.save.mockRejectedValue(new Error("DB failure"));
    const result = await useCase.execute(makeCommand({ body: "Nice post!" }));
    assert.ok(!result.ok, "Expected err result");
    assert.strictEqual(result.error.code, "INTERNAL_ERROR");
  });
});
