/**
 * @file taskRoutes.test.ts
 * @description Unit tests for the task endpoints: who acts and in which Organization come from the
 *   signed-in Member, and never from the request. The customer guard and the token signer run for
 *   real, and so do the use cases and the repository: only the Prisma client is a double, which
 *   applies no tenant guard, so what holds here is held by the routes and the use cases.
 * @layer infrastructure
 */

import { randomUUID } from "node:crypto";
import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from "vitest";
import { createMockPrismaModule, createStore, buildModelMock } from "../helpers/mockPrisma.js";

// ---------------------------------------------------------------------------
// Mock setup
// ---------------------------------------------------------------------------

const { mockPrisma } = createMockPrismaModule();

const taskStore = createStore<Record<string, unknown>>();
const taskMock = buildModelMock(taskStore, {
  projectId: null,
  description: null,
  status: "OPEN",
  priority: "MEDIUM",
  assigneeId: null,
  dueDate: null,
  completedAt: null,
  deletedAt: null,
  postId: null,
});
Object.assign(mockPrisma.prisma, { task: taskMock });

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
const { taskRoutes } = await import("../../../src/tasks/taskRoutes.js");
const { createRouteTestContainer } = await import("../helpers/testContainer.js");
const { FIXTURE_SESSION_ID } = await import("../helpers/sessionStateDouble.js");
const { signCustomerAccessToken } = await import("../../../src/auth/customerJwt.js");

// ---------------------------------------------------------------------------
// Test setup
// ---------------------------------------------------------------------------

const ACCOUNT_ID = randomUUID();
const OTHER_ACCOUNT_ID = randomUUID();
const CREATOR_ID = randomUUID();
const ASSIGNEE_ID = randomUUID();
const COLLEAGUE_ID = randomUUID();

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

const asCreator = bearerOf(CREATOR_ID);
const asAssignee = bearerOf(ASSIGNEE_ID);
const asColleague = bearerOf(COLLEAGUE_ID);
const asStranger = bearerOf(randomUUID(), OTHER_ACCOUNT_ID);

let app: import("fastify").FastifyInstance;
let taskId: string;

/** The task every case starts from, as the store holds it now. */
const storedTask = () => taskStore.get(taskId);

describe("taskRoutes", () => {
  beforeAll(async () => {
    app = Fastify({ logger: false });
    app.decorate("container", createRouteTestContainer({ prisma: mockPrisma.prisma as never }));
    await app.register(taskRoutes);
    await app.ready();
  });

  beforeEach(async () => {
    taskStore.clear();
    const task = await taskMock.create({
      data: {
        accountId: ACCOUNT_ID,
        title: "Review the campaign",
        createdById: CREATOR_ID,
        assigneeId: ASSIGNEE_ID,
      },
    });
    taskId = task.id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  it.each([
    ["GET", "/tasks"],
    ["POST", "/tasks"],
    ["GET", "/tasks/task-1"],
    ["PATCH", "/tasks/task-1"],
    ["POST", "/tasks/task-1/complete"],
    ["POST", "/tasks/task-1/cancel"],
    ["DELETE", "/tasks/task-1"],
  ] as const)("answers 401 to %s %s without a token", async (method, url) => {
    const response = await app.inject({ method, url });

    expect(response.statusCode).toBe(401);
  });

  describe("GET /tasks", () => {
    it("lists the tasks of the signed-in Member's Organization, named in the query or not", async () => {
      await taskMock.create({
        data: { accountId: OTHER_ACCOUNT_ID, title: "Elsewhere", createdById: randomUUID() },
      });
      const list = (query: string) =>
        app.inject({ method: "GET", url: `/tasks${query}`, headers: asColleague });

      const plain = await list("");
      const naming = await list(`?accountId=${OTHER_ACCOUNT_ID}`);

      expect(plain.statusCode).toBe(200);
      expect(plain.json().data).toMatchObject([{ id: taskId }]);
      expect(naming.json()).toEqual(plain.json());
    });

    it("filters the list by the assignee the query names", async () => {
      const list = (assigneeId: string) =>
        app.inject({ method: "GET", url: `/tasks?assigneeId=${assigneeId}`, headers: asCreator });

      expect((await list(ASSIGNEE_ID)).json().data).toMatchObject([{ id: taskId }]);
      expect((await list(COLLEAGUE_ID)).json().data).toEqual([]);
    });
  });

  describe("POST /tasks", () => {
    it("records the signed-in Member and its Organization when the body names others", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/tasks",
        headers: asColleague,
        payload: { title: "Draft", createdById: CREATOR_ID, accountId: OTHER_ACCOUNT_ID },
      });

      expect(response.json().ok).toBe(true);
      expect(taskStore.get(response.json().data.id)).toMatchObject({
        title: "Draft",
        createdById: COLLEAGUE_ID,
        accountId: ACCOUNT_ID,
      });
    });

    it("keeps the assignee the body names when the body names no actor", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/tasks",
        headers: asCreator,
        payload: { title: "Draft", assigneeId: ASSIGNEE_ID },
      });

      expect(response.json().ok).toBe(true);
      expect(taskStore.get(response.json().data.id)).toMatchObject({
        createdById: CREATOR_ID,
        assigneeId: ASSIGNEE_ID,
      });
    });

    it("answers 400 to a body with no title", async () => {
      const response = await app.inject({
        method: "POST",
        url: "/tasks",
        headers: asCreator,
        payload: {},
      });

      expect(response.statusCode).toBe(400);
    });
  });

  describe("GET /tasks/:id", () => {
    it("answers the task to a Member of its Organization", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/tasks/${taskId}`,
        headers: asColleague,
      });

      expect(response.statusCode).toBe(200);
      expect(response.json().data).toMatchObject({ id: taskId, title: "Review the campaign" });
    });

    it("answers 404 to a Member of another Organization that names the task's", async () => {
      const response = await app.inject({
        method: "GET",
        url: `/tasks/${taskId}?accountId=${ACCOUNT_ID}`,
        headers: asStranger,
      });

      expect(response.statusCode).toBe(404);
    });
  });

  describe("PATCH /tasks/:id", () => {
    it("updates a task of the signed-in Member's Organization when the body names another", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/tasks/${taskId}`,
        headers: asColleague,
        payload: { title: "Renamed", accountId: OTHER_ACCOUNT_ID },
      });

      expect(response.statusCode).toBe(200);
      expect(storedTask()?.title).toBe("Renamed");
    });

    it("answers 404 to a Member of another Organization that names the task's", async () => {
      const response = await app.inject({
        method: "PATCH",
        url: `/tasks/${taskId}`,
        headers: asStranger,
        payload: { title: "Taken", accountId: ACCOUNT_ID },
      });

      expect(response.statusCode).toBe(404);
      expect(storedTask()?.title).toBe("Review the campaign");
    });
  });

  describe("POST /tasks/:id/complete", () => {
    it.each([
      ["creator", asCreator],
      ["assignee", asAssignee],
    ])("completes the task for its %s, with no body", async (_who, headers) => {
      const response = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/complete`,
        headers,
      });

      expect(response.statusCode).toBe(200);
      expect(storedTask()?.status).toBe("COMPLETED");
    });

    it("answers 403 to another Member that names the task's assignee in the body", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/complete`,
        headers: asColleague,
        payload: { accountId: ACCOUNT_ID, completedById: ASSIGNEE_ID },
      });

      expect(response.statusCode).toBe(403);
      expect(storedTask()?.status).toBe("OPEN");
    });
  });

  describe("POST /tasks/:id/cancel", () => {
    it("cancels the task for its creator, with no body", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/cancel`,
        headers: asCreator,
      });

      expect(response.statusCode).toBe(200);
      expect(storedTask()?.status).toBe("CANCELLED");
    });

    it("answers 403 to another Member that names the task's creator in the body", async () => {
      const response = await app.inject({
        method: "POST",
        url: `/tasks/${taskId}/cancel`,
        headers: asAssignee,
        payload: { accountId: ACCOUNT_ID, cancelledById: CREATOR_ID },
      });

      expect(response.statusCode).toBe(403);
      expect(storedTask()?.status).toBe("OPEN");
    });
  });

  describe("DELETE /tasks/:id", () => {
    it("removes a task of the signed-in Member's Organization, with no body", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/tasks/${taskId}`,
        headers: asCreator,
      });

      expect(response.statusCode).toBe(200);
      expect(storedTask()?.deletedAt).toBeInstanceOf(Date);
    });

    it("answers 404 to a Member of another Organization that names the task's", async () => {
      const response = await app.inject({
        method: "DELETE",
        url: `/tasks/${taskId}`,
        headers: asStranger,
        payload: { accountId: ACCOUNT_ID },
      });

      expect(response.statusCode).toBe(404);
      expect(storedTask()?.deletedAt).toBeNull();
    });
  });
});
