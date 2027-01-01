/**
 * @file approvalRoutes.test.ts
 * @description Unit tests for content approval workflow endpoints.
 *   Uses mocked Prisma stores and a real Fastify instance to test HTTP endpoint behavior. The
 *   customer guard and the token signer run for real, and so do the use cases and the
 *   repositories: only the Prisma client is a double, behind the real tenant guard. Two Members of
 *   one Organization sign their requests, because the guard does not separate them, and one of
 *   another Organization, because the guard does not cover the review models.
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

// Approval request store with include resolver for reviews
const approvalRequestStore = createStore<Record<string, unknown>>();
const approvalReviewStore = createStore<Record<string, unknown>>();

const reviewsOf = (requestId: unknown) =>
  approvalReviewStore.all().filter((review) => review.requestId === requestId);

const approvalRequestMock = buildModelMock(
  approvalRequestStore,
  { status: "PENDING", comment: null },
  "id",
  (record, include) => ({
    ...record,
    ...(include.reviews && { reviews: reviewsOf(record.id) }),
  })
);

// Post defaults that satisfy the domain mapper (contents, media)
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

const postStore = createStore<Record<string, unknown>>();
const postMock = buildModelMock(postStore, postDefaults);
joinRows(approvalRequestStore, (request) => ({
  post: postStore.get(request.postId as string),
  reviews: reviewsOf(request.id),
}));
const workflowMock = buildModelMock(createStore<Record<string, unknown>>(), {
  description: null,
  isDefault: true,
  isActive: true,
});

// Add extra models needed by approval routes and their repositories
const extraModels = {
  approvalRequest: approvalRequestMock,
  approvalReview: buildModelMock(approvalReviewStore),
  approvalWorkflow: workflowMock,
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
const { approvalRoutes } = await import("../../../src/approvals/approvalRoutes.js");
const { createRouteTestContainer } = await import("../helpers/testContainer.js");
const { FIXTURE_SESSION_ID } = await import("../helpers/sessionStateDouble.js");
const { signCustomerAccessToken } = await import("../../../src/auth/customerJwt.js");

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

const ACCOUNT_ID = randomUUID();
const OTHER_ACCOUNT_ID = randomUUID();
const PROJECT_ID = randomUUID();
const SUBMITTER_ID = randomUUID();
const REVIEWER_ID = randomUUID();

/** The Authorization header of a signed-in Member. */
function bearerOf(memberId: string, accountId = ACCOUNT_ID): { authorization: string } {
  const token = signCustomerAccessToken({
    sub: memberId,
    sid: FIXTURE_SESSION_ID,
    accountId,
    roleId: "role-member",
    roleName: "MEMBER",
    permissions: [],
  });
  return { authorization: `Bearer ${token}` };
}

const asSubmitter = bearerOf(SUBMITTER_ID);
const asReviewer = bearerOf(REVIEWER_ID);
const asStranger = bearerOf(randomUUID(), OTHER_ACCOUNT_ID);

let app: import("fastify").FastifyInstance;
let testPostId: string;

async function createTestApp() {
  const localApp = Fastify({ logger: false });
  const container = createRouteTestContainer({
    prisma: withTenantGuard(mockPrisma.prisma) as never,
  });

  localApp.decorate("container", container);
  await localApp.register(approvalRoutes);
  await localApp.ready();
  return { app: localApp };
}

async function seedPost(): Promise<string> {
  const post = await postMock.create({ data: { projectId: PROJECT_ID, accountId: ACCOUNT_ID } });
  return post.id as string;
}

/** Submits a new post in the name of the submitter and answers the request's id. */
async function submitNewPost(): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: `/posts/${await seedPost()}/submit-for-review`,
    headers: asSubmitter,
    payload: {},
  });
  expect(response.statusCode).toBe(201);
  return response.json().data.requestId;
}

/** Stores the default review workflow of an Organization, with two levels. */
async function seedDefaultWorkflow(accountId: string): Promise<string> {
  const level = { role: null, assigneeId: null, requireAll: false };
  const workflow = await workflowMock.create({
    data: {
      accountId,
      name: `Default of ${accountId}`,
      levels: [
        { ...level, id: randomUUID(), order: 1 },
        { ...level, id: randomUUID(), order: 2 },
      ],
    },
  });
  return workflow.id as string;
}

describe("approvalRoutes Integration Tests", () => {
  beforeAll(async () => {
    const result = await createTestApp();
    app = result.app;
    testPostId = await seedPost();
  });

  afterAll(async () => {
    await app.close();
  });

  // --- POST /posts/:postId/submit-for-review ---

  describe("POST /posts/:postId/submit-for-review", () => {
    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/submit-for-review`,
        payload: {},
      });
      expect(response.statusCode).toBe(401);
    });

    it("submits post for review successfully", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${testPostId}/submit-for-review`,
        headers: asSubmitter,
        payload: { comment: "Ready for review" },
      });

      const body = response.json();
      expect(response.statusCode).toBe(201);
      expect(body.ok).toBe(true);
      expect(approvalRequestStore.get(body.data.requestId)).toMatchObject({
        postId: testPostId,
        submitterId: SUBMITTER_ID,
        comment: "Ready for review",
      });
    });

    it("records the signed-in Member as the submitter when the body names another", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/posts/${await seedPost()}/submit-for-review`,
        headers: asSubmitter,
        payload: { submitterId: REVIEWER_ID },
      });

      expect(response.statusCode).toBe(201);
      const stored = approvalRequestStore.get(response.json().data.requestId);
      expect(stored?.submitterId).toBe(SUBMITTER_ID);
    });

    it("rejects invalid postId format", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/posts/not-a-uuid/submit-for-review",
        headers: asSubmitter,
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });

    it("applies the default workflow of the signed-in Member's Organization when the body names another", async () => {
      const ownWorkflowId = await seedDefaultWorkflow(ACCOUNT_ID);
      await seedDefaultWorkflow(OTHER_ACCOUNT_ID);

      const response = await app.inject({
        method: "POST",
        url: `/posts/${await seedPost()}/submit-for-review`,
        headers: asSubmitter,
        payload: { accountId: OTHER_ACCOUNT_ID },
      });
      await workflowMock.delete({ where: { id: ownWorkflowId } });

      expect(response.statusCode).toBe(201);
      const stored = approvalRequestStore.get(response.json().data.requestId);
      expect(stored?.workflowId).toBe(ownWorkflowId);
    });
  });

  // --- POST /approvals/:id/approve ---

  describe("POST /approvals/:id/approve", () => {
    let approvalRequestId: string;

    beforeEach(async () => {
      approvalRequestId = await submitNewPost();
    });

    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${approvalRequestId}/approve`,
        payload: {},
      });
      expect(response.statusCode).toBe(401);
    });

    it("refuses the submitter's own approval when the body names another reviewer", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${approvalRequestId}/approve`,
        headers: asSubmitter,
        payload: { reviewerId: REVIEWER_ID },
      });

      expect(response.statusCode).toBe(400);
      expect(reviewsOf(approvalRequestId)).toEqual([]);
      expect(approvalRequestStore.get(approvalRequestId)?.status).toBe("PENDING");
    });

    it("approves post successfully", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${approvalRequestId}/approve`,
        headers: asReviewer,
        payload: { comment: "Looks good" },
      });

      const body = response.json();
      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data?.approved).toBe(true);
    });

    it("records the signed-in Member as the reviewer when the body names another", async () => {
      const requestId = await submitNewPost();

      const response = await app.inject({
        method: "POST",
        url: `/approvals/${requestId}/approve`,
        headers: asReviewer,
        payload: { reviewerId: randomUUID() },
      });

      expect(response.statusCode).toBe(200);
      expect(reviewsOf(requestId)).toMatchObject([
        { reviewerId: REVIEWER_ID, decision: "APPROVED" },
      ]);
    });

    it("returns 404 for non-existent approval", async () => {
      const fakeId = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${fakeId}/approve`,
        headers: asReviewer,
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().ok).toBe(false);
    });
  });

  // --- POST /approvals/:id/reject ---

  describe("POST /approvals/:id/reject", () => {
    let rejectableRequestId: string;

    beforeEach(async () => {
      rejectableRequestId = await submitNewPost();
    });

    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${rejectableRequestId}/reject`,
        payload: {},
      });
      expect(response.statusCode).toBe(401);
    });

    it("refuses the submitter's own rejection when the body names another reviewer", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${rejectableRequestId}/reject`,
        headers: asSubmitter,
        payload: { reviewerId: REVIEWER_ID, comment: "Needs more work" },
      });

      expect(response.statusCode).toBe(400);
      expect(reviewsOf(rejectableRequestId)).toEqual([]);
      expect(approvalRequestStore.get(rejectableRequestId)?.status).toBe("PENDING");
    });

    it("rejects post successfully", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${rejectableRequestId}/reject`,
        headers: asReviewer,
        payload: { comment: "Needs more work" },
      });

      const body = response.json();
      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data?.rejected).toBe(true);
    });

    it("records the signed-in Member as the reviewer when the body names another", async () => {
      const requestId = await submitNewPost();

      const response = await app.inject({
        method: "POST",
        url: `/approvals/${requestId}/reject`,
        headers: asReviewer,
        payload: { reviewerId: randomUUID(), comment: "Needs more work" },
      });

      expect(response.statusCode).toBe(200);
      expect(reviewsOf(requestId)).toMatchObject([
        { reviewerId: REVIEWER_ID, decision: "REJECTED" },
      ]);
    });

    it("returns 404 for non-existent approval", async () => {
      const fakeId = "b2c3d4e5-f6a7-4b8c-9d0e-1f2a3b4c5d6e";
      const response = await app.inject({
        method: "POST",
        url: `/approvals/${fakeId}/reject`,
        headers: asReviewer,
        payload: {},
      });

      expect(response.statusCode).toBe(404);
      expect(response.json().ok).toBe(false);
    });
  });

  // --- GET /posts/:postId/approvals ---

  describe("GET /posts/:postId/approvals", () => {
    it("returns 401 without auth token", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/posts/${testPostId}/approvals`,
      });
      expect(response.statusCode).toBe(401);
    });

    it("returns approval history for post", async () => {
      const requestId = await submitNewPost();
      const postId = approvalRequestStore.get(requestId)?.postId as string;

      const response = await app.inject({
        method: "GET",
        url: `/posts/${postId}/approvals`,
        headers: asReviewer,
      });

      const body = response.json();
      expect(response.statusCode).toBe(200);
      expect(body.ok).toBe(true);
      expect(body.data.approvals).toMatchObject([
        { id: requestId, postId, submitterId: SUBMITTER_ID, status: "PENDING", reviews: [] },
      ]);
    });
  });

  // --- GET /approvals/pending ---

  describe("GET /approvals/pending", () => {
    /** The ids of the requests a Member's queue holds. */
    async function pendingOf(headers: { authorization: string }, query = ""): Promise<string[]> {
      const response = await app.inject({
        method: "GET",
        url: `/approvals/pending${query}`,
        headers,
      });
      expect(response.statusCode).toBe(200);
      return response.json().data.approvals.map((approval: { id: string }) => approval.id);
    }

    it("returns 401 without auth token", async () => {
      const response = await app.inject({ method: "GET", url: "/approvals/pending" });
      expect(response.statusCode).toBe(401);
    });

    it("returns pending approvals for reviewer", async () => {
      const requestId = await submitNewPost();

      expect(await pendingOf(asReviewer)).toContain(requestId);
      expect(await pendingOf(asSubmitter)).not.toContain(requestId);
    });

    it("returns the signed-in Member's own queue when the query names another reviewer", async () => {
      const requestId = await submitNewPost();

      expect(await pendingOf(asSubmitter, `?reviewerId=${REVIEWER_ID}`)).not.toContain(requestId);
    });

    it("holds no request of another Organization", async () => {
      await submitNewPost();

      expect(await pendingOf(asStranger)).toEqual([]);
    });

    it("answers each request with its post, its submitter, its comment and its dates", async () => {
      await app.inject({
        method: "POST",
        url: `/posts/${await seedPost()}/submit-for-review`,
        headers: asSubmitter,
        payload: { comment: "Ready" },
      });

      const response = await app.inject({
        method: "GET",
        url: "/approvals/pending",
        headers: asReviewer,
      });

      expect(response.json().data.approvals).toContainEqual({
        id: expect.any(String),
        postId: expect.any(String),
        submitterId: SUBMITTER_ID,
        status: "PENDING",
        comment: "Ready",
        reviews: [],
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
    });
  });

  describe("a Member of another Organization", () => {
    const UNKNOWN_ID = randomUUID();

    /** The status and the body of a request by the stranger, with the id it named taken out. */
    async function answerFor(method: "GET" | "POST", urlOf: (id: string) => string, id: string) {
      const response = await app.inject({
        method,
        url: urlOf(id),
        headers: asStranger,
        ...(method === "POST" && { payload: { comment: "From elsewhere" } }),
      });
      return { status: response.statusCode, body: response.body.replaceAll(id, "<id>") };
    }

    it.each([
      ["submits", "POST", (id: string) => `/posts/${id}/submit-for-review`, 404],
      ["reads the history of", "GET", (id: string) => `/posts/${id}/approvals`, 200],
    ] as const)("%s a post as one that does not exist", async (_verb, method, urlOf, status) => {
      const requestId = await submitNewPost();
      const postId = approvalRequestStore.get(requestId)?.postId as string;

      const foreign = await answerFor(method, urlOf, postId);

      expect(foreign.status).toBe(status);
      expect(foreign).toEqual(await answerFor(method, urlOf, UNKNOWN_ID));
      expect(
        approvalRequestStore.all().filter((request) => request.postId === postId)
      ).toHaveLength(1);
    });

    it.each(["approve", "reject"])(
      "gets the answer of a request that does not exist to its %s, and records no review",
      async (action) => {
        const requestId = await submitNewPost();
        const urlOf = (id: string) => `/approvals/${id}/${action}`;

        const foreign = await answerFor("POST", urlOf, requestId);

        expect(foreign.status).toBe(404);
        expect(foreign).toEqual(await answerFor("POST", urlOf, UNKNOWN_ID));
        expect(reviewsOf(requestId)).toEqual([]);
        expect(approvalRequestStore.get(requestId)?.status).toBe("PENDING");
      }
    );
  });
});
