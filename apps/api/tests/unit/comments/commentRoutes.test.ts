/**
 * @file commentRoutes.test.ts
 * @description Unit tests for in-context comments system endpoints.
 *   Uses mocked Prisma stores and a real Fastify instance to test HTTP endpoint behavior. The
 *   customer guard, the token signer, the use cases and the repository run for real, and the
 *   Prisma double sits behind the real tenant guard. Two Members of one Organization and one of
 *   another sign the requests.
 * @layer infrastructure
 */

import { randomUUID } from "node:crypto";
import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from "vitest";
import { createMockPrismaModule, createStore, buildModelMock } from "../helpers/mockPrisma.js";
import { joinRows, withTenantGuard } from "../helpers/tenantScopedPrisma.js";

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma } = createMockPrismaModule();

// Post defaults that satisfy the domain mapper
const postDefaults = {
  status: "DRAFT",
  deletedAt: null,
  publishedAt: null,
  scheduledAt: null,
  title: null,
  excerpt: null,
  language: "EN",
  tags: [],
  platformOverrides: {},
  contents: [],
  media: [],
};

// PostComment defaults
const commentDefaults = {
  deletedAt: null,
  editedAt: null,
  parentId: null,
};

const postStore = createStore<Record<string, unknown>>();
const postMock = buildModelMock(postStore, postDefaults);
const commentStore = joinRows(createStore<Record<string, unknown>>(), (comment) => ({
  post: postStore.get(comment.postId as string),
}));
const commentMock = buildModelMock(commentStore, commentDefaults);

// Add extra models needed by comment routes and their repositories
const extraModels = {
  postComment: commentMock,
  post: postMock,
  projectMember: buildModelMock(createStore()),
  channel: buildModelMock(createStore()),
};
Object.assign(mockPrisma.prisma, extraModels);

vi.mock("@infra/prisma", async (importOriginal) => {
  const original = await importOriginal<Record<string, unknown>>();
  return { ...original, prisma: mockPrisma.prisma };
});

vi.mock("../../../src/lib/logger.js", () => {
  const noop = vi.fn();
  const noopLogger = {
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    trace: noop,
    fatal: noop,
    child: () => noopLogger,
  };
  return { logger: noopLogger, authLogger: noopLogger, createLogger: () => noopLogger };
});

// ---------------------------------------------------------------------------
// Dynamic imports after mocks
// ---------------------------------------------------------------------------

const Fastify = (await import("fastify")).default;
const { commentRoutes } = await import("../../../src/comments/commentRoutes.js");
const { createRouteTestContainer } = await import("../helpers/testContainer.js");
const { FIXTURE_SESSION_ID } = await import("../helpers/sessionStateDouble.js");
const { signCustomerAccessToken } = await import("../../../src/auth/customerJwt.js");

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

const COLLEAGUE_ID = randomUUID();
const ACCOUNT_ID = randomUUID();
const OTHER_ACCOUNT_ID = randomUUID();

let app: import("fastify").FastifyInstance;
let authorToken: string;
let colleagueToken: string;
let testPostId: string;
let testMemberId: string;

/** The access token of a signed-in Member. */
function tokenOf(
  memberId: string,
  roleName: "MEMBER" | "OWNER",
  accountId: string = ACCOUNT_ID
): string {
  return signCustomerAccessToken({
    sub: memberId,
    sid: FIXTURE_SESSION_ID,
    accountId,
    roleId: `role-${roleName.toLowerCase()}`,
    roleName,
    permissions: [],
  });
}

async function createTestApp() {
  const localApp = Fastify({ logger: false });
  const container = createRouteTestContainer({
    prisma: withTenantGuard(mockPrisma.prisma) as never,
  });

  localApp.decorate("container", container);
  await localApp.register(commentRoutes);
  await localApp.ready();
  return { app: localApp };
}

async function seedPost(accountId: string): Promise<string> {
  const post = await postMock.create({ data: { projectId: randomUUID(), accountId } });
  return post.id as string;
}

describe("commentRoutes Integration Tests", () => {
  beforeAll(async () => {
    const result = await createTestApp();
    app = result.app;

    testPostId = await seedPost(ACCOUNT_ID);
    testMemberId = randomUUID();

    authorToken = tokenOf(testMemberId, "MEMBER");
    colleagueToken = tokenOf(COLLEAGUE_ID, "OWNER");
  });

  afterAll(async () => {
    await app.close();
  });

  // --- POST /posts/:postId/comments ---

  describe("POST /posts/:postId/comments", () => {
    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        payload: {
          body: "Unauthenticated comment",
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it("creates comment successfully", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "This is a test comment",
        },
      });

      const parsed = JSON.parse(response.body);
      expect(response.statusCode).toBe(201);
      expect(parsed.ok).toBe(true);
      expect(parsed.data?.id).toBeTruthy();
    });

    it("records the signed-in Member as the author when the body names another", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${colleagueToken}` },
        payload: { authorId: testMemberId, body: "Signed by a colleague" },
      });

      expect(response.statusCode).toBe(201);
      expect(commentStore.get(response.json().data.id)?.authorId).toBe(COLLEAGUE_ID);
    });

    it("creates reply to existing comment", async () => {
      // First create a parent comment
      const parentResponse = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "Parent comment for reply test",
        },
      });

      const parentBody = JSON.parse(parentResponse.body);
      expect(parentResponse.statusCode).toBe(201);
      const parentId = parentBody.data?.id;
      expect(parentId).toBeTruthy();

      // Create a reply
      const replyResponse = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "This is a reply",
          parentId,
        },
      });

      const replyBody = JSON.parse(replyResponse.body);
      expect(replyResponse.statusCode).toBe(201);
      expect(replyBody.ok).toBe(true);
      expect(replyBody.data?.id).toBeTruthy();
    });

    it("rejects empty body", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "",
        },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  // --- GET /posts/:postId/comments ---

  describe("GET /posts/:postId/comments", () => {
    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/posts/${testPostId}/comments`,
      });
      expect(response.statusCode).toBe(401);
    });

    it("lists comments for post", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
      });

      const parsed = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(parsed.ok).toBe(true);
      expect(Array.isArray(parsed.data?.items)).toBeTruthy();
    });

    it("supports parentOnly filter", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/posts/${testPostId}/comments?parentOnly=true`,
        headers: { authorization: `Bearer ${authorToken}` },
      });

      const parsed = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(parsed.ok).toBe(true);
    });
  });

  // --- PATCH /comments/:id ---

  describe("PATCH /comments/:id", () => {
    let editableCommentId: string;

    beforeAll(async () => {
      // Create a comment to edit
      const createResponse = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "Comment to be edited",
        },
      });

      const createBody = JSON.parse(createResponse.body);
      expect(createBody.data?.id).toBeTruthy();
      editableCommentId = createBody.data.id;
    });

    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/comments/${editableCommentId}`,
        payload: {
          body: "Updated without auth",
        },
      });
      expect(response.statusCode).toBe(401);
    });

    it("edits comment successfully", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/comments/${editableCommentId}`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "Updated comment body",
        },
      });

      const parsed = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(parsed.ok).toBe(true);
      expect(parsed.data?.updated).toBe(true);
    });

    it("refuses a Member that names the comment's author as the editor", async () => {
      const before = commentStore.get(editableCommentId)?.body;

      const response = await app.inject({
        method: "PATCH",
        url: `/comments/${editableCommentId}`,
        headers: { authorization: `Bearer ${colleagueToken}` },
        payload: { editorId: testMemberId, body: "Rewritten by a colleague" },
      });

      expect(response.statusCode).toBe(400);
      expect(commentStore.get(editableCommentId)?.body).toBe(before);
    });

    it("rejects edit with empty body", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/comments/${editableCommentId}`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: {
          body: "",
        },
      });

      expect(response.statusCode).toBe(400);
    });
  });

  // --- DELETE /comments/:id ---

  describe("DELETE /comments/:id", () => {
    let deletableCommentId: string;
    let foreignCommentId: string;

    beforeEach(async () => {
      // Two comments of the author. Moderation does not exist: only the author can delete one,
      // whatever the role of the caller.
      const createDeletable = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: { body: "Comment to be deleted by author" },
      });
      deletableCommentId = JSON.parse(createDeletable.body).data.id;

      const createForeign = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
        payload: { body: "Comment a stranger cannot delete" },
      });
      foreignCommentId = JSON.parse(createForeign.body).data.id;
    });

    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/comments/${deletableCommentId}`,
      });
      expect(response.statusCode).toBe(401);
    });

    it("soft deletes own comment when caller is the author", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/comments/${deletableCommentId}`,
        headers: { authorization: `Bearer ${authorToken}` },
      });

      const parsed = JSON.parse(response.body);
      expect(response.statusCode).toBe(200);
      expect(parsed.ok).toBe(true);
      expect(parsed.data?.deleted).toBe(true);
    });

    it("rejects delete when caller is not the comment author", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/comments/${foreignCommentId}`,
        headers: { authorization: `Bearer ${colleagueToken}` },
      });

      expect(response.statusCode).toBe(403);
      const parsed = JSON.parse(response.body);
      expect(parsed.ok).toBe(false);
    });
  });

  // --- Two Organizations ---

  describe("a Member of another Organization", () => {
    const UNKNOWN_ID = randomUUID();
    let strangerToken: string;
    let commentId: string;

    /** The status and the body of a request by the stranger, with the id it named taken out. */
    async function answerFor(
      method: "GET" | "POST" | "PATCH" | "DELETE",
      urlOf: (id: string) => string,
      id: string,
      payload?: Record<string, unknown>
    ) {
      const response = await app.inject({
        method,
        url: urlOf(id),
        headers: { authorization: `Bearer ${strangerToken}` },
        ...(payload !== undefined && { payload }),
      });
      return { status: response.statusCode, body: response.body.replaceAll(id, "<id>") };
    }

    beforeAll(async () => {
      strangerToken = tokenOf(randomUUID(), "OWNER", OTHER_ACCOUNT_ID);
      const comment = await commentMock.create({
        data: { postId: testPostId, authorId: testMemberId, body: "Private", mentions: [] },
      });
      commentId = comment.id as string;
    });

    it("writes no comment on the post, which it is told does not exist", async () => {
      const urlOf = (id: string) => `/posts/${id}/comments`;
      const before = commentStore.all().length;

      const foreign = await answerFor("POST", urlOf, testPostId, { body: "From elsewhere" });

      expect(foreign.status).toBe(404);
      expect(foreign).toEqual(
        await answerFor("POST", urlOf, UNKNOWN_ID, { body: "From elsewhere" })
      );
      expect(commentStore.all()).toHaveLength(before);
    });

    it("cannot reply to the comment from a post of its own", async () => {
      const ownPostId = await seedPost(OTHER_ACCOUNT_ID);
      const reply = async (parentId: string) => {
        const { status, body } = await answerFor(
          "POST",
          (id) => `/posts/${id}/comments`,
          ownPostId,
          { body: "Planted", parentId }
        );
        return { status, body: body.replaceAll(parentId, "<id>") };
      };

      const foreign = await reply(commentId);

      expect(foreign.status).toBe(404);
      expect(foreign).toEqual(await reply(UNKNOWN_ID));
      expect(commentStore.all().filter((c) => c.parentId === commentId)).toEqual([]);
    });

    it("lists the post's comments as those of a post that does not exist", async () => {
      const urlOf = (id: string) => `/posts/${id}/comments`;

      const foreign = await answerFor("GET", urlOf, testPostId);

      expect(foreign.status).toBe(200);
      expect(JSON.parse(foreign.body).data).toEqual({ items: [], totalCount: 0 });
      expect(foreign).toEqual(await answerFor("GET", urlOf, UNKNOWN_ID));
    });

    it("does not appear in the thread of a comment its own row names as parent", async () => {
      const ownPostId = await seedPost(OTHER_ACCOUNT_ID);
      const planted = await commentMock.create({
        data: { postId: ownPostId, authorId: randomUUID(), parentId: commentId, body: "Planted" },
      });

      const response = await app.inject({
        method: "GET",
        url: `/posts/${testPostId}/comments`,
        headers: { authorization: `Bearer ${authorToken}` },
      });
      commentStore.remove(planted.id as string);

      const thread = response.json().data.items.find((c: { id: string }) => c.id === commentId);
      expect(thread).toMatchObject({ id: commentId, body: "Private" });
      expect(thread).not.toHaveProperty("replies");
    });

    it("pages its own post from a foreign cursor as from one that does not exist", async () => {
      const ownPostId = await seedPost(OTHER_ACCOUNT_ID);
      await commentMock.create({
        data: { postId: ownPostId, authorId: randomUUID(), body: "Own", mentions: [] },
      });
      const page = (cursor: string) =>
        answerFor("GET", (id) => `/posts/${ownPostId}/comments?cursor=${id}`, cursor);
      const cursorRow = commentStore.get(commentId);
      commentStore.update(commentId, { createdAt: new Date(0) });

      const foreign = await page(commentId);
      commentStore.update(commentId, { createdAt: cursorRow?.createdAt });

      expect(foreign).toEqual(await page(UNKNOWN_ID));
    });

    it.each([
      ["edits", "PATCH", { body: "Rewritten" }],
      ["deletes", "DELETE", undefined],
    ] as const)("%s the comment as one that does not exist", async (_verb, method, payload) => {
      const urlOf = (id: string) => `/comments/${id}`;

      const foreign = await answerFor(method, urlOf, commentId, payload);

      expect(foreign.status).toBe(404);
      expect(foreign).toEqual(await answerFor(method, urlOf, UNKNOWN_ID, payload));
      expect(commentStore.get(commentId)).toMatchObject({ body: "Private", deletedAt: null });
    });
  });
});
