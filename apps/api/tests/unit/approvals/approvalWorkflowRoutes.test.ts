/**
 * @file approvalWorkflowRoutes.test.ts
 * @description Unit tests for the approval workflow routes' create, update and delete answers,
 *   through the HTTP interface. The plugin resolves its use cases from the container, so the suite
 *   registers a double for each and drives its result; the customer guard runs for real against a
 *   signed customer token. A failure is answered with the status the error registry gives its code.
 * @layer infrastructure
 */

import { describe, it, beforeAll, beforeEach, afterAll, expect, vi } from "vitest";
import { err, findErrorDefinition, ok } from "@shared/types";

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
const { approvalWorkflowRoutes } = await import("../../../src/approvals/approvalWorkflowRoutes.js");
const { Container } = await import("../../../src/infrastructure/container/Container.js");
const { TOKENS } = await import("../../../src/infrastructure/container/types.js");
const { signCustomerAccessToken } = await import("../../../src/auth/customerJwt.js");
const { registerLiveSessions } = await import("../helpers/sessionStateDouble.js");
const { UseCaseError, USE_CASE_ERRORS } = await import("@core/application/UseCase.js");

// ---------------------------------------------------------------------------
// Factories
// ---------------------------------------------------------------------------

const ACCOUNT_ID = "account-approvals-1";
const OTHER_ACCOUNT_ID = "account-approvals-2";
const WORKFLOW_ID = "workflow-1";

/** The use case doubles the container hands the plugin. */
const useCases = {
  create: { execute: vi.fn() },
  update: { execute: vi.fn() },
  remove: { execute: vi.fn() },
  list: { execute: vi.fn() },
};

/**
 * @description Builds a use case failure with the given code.
 * @param code - A `USE_CASE_ERRORS` code
 * @param message - The failure's message
 * @returns The failed result a use case answers
 */
function makeFailure(code: string, message = `failed with ${code}`) {
  return err(new UseCaseError(message, code));
}

/**
 * @description Builds the body of a workflow creation.
 * @param overrides - Fields that replace the defaults
 * @returns A body the creation schema accepts
 */
function makeCreateBody(overrides: Record<string, unknown> = {}) {
  return { name: "Two-step review", levels: [{ order: 1 }], ...overrides };
}

/**
 * @description Builds the body of a workflow update.
 * @param overrides - Fields that replace the defaults
 * @returns A body the update schema accepts
 */
function makeUpdateBody(overrides: Record<string, unknown> = {}) {
  return { name: "Renamed review", ...overrides };
}

/**
 * @description Builds the bearer header of a signed-in customer of the test account.
 * @returns The Authorization header value
 */
function makeBearer(): string {
  return `Bearer ${signCustomerAccessToken({
    sub: "customer-approvals-1",
    sid: "fixture-session",
    accountId: ACCOUNT_ID,
    roleId: "role-owner",
    roleName: "OWNER",
    permissions: [],
  })}`;
}

let app: import("fastify").FastifyInstance;

async function createTestApp() {
  const localApp = Fastify({ logger: false });
  const container = new Container();
  container.registerInstance(TOKENS.CreateApprovalWorkflowUseCase, useCases.create);
  container.registerInstance(TOKENS.UpdateApprovalWorkflowUseCase, useCases.update);
  container.registerInstance(TOKENS.DeleteApprovalWorkflowUseCase, useCases.remove);
  container.registerInstance(TOKENS.ListApprovalWorkflowsQuery, useCases.list);
  registerLiveSessions(container);
  localApp.decorate("container", container);
  await localApp.register(approvalWorkflowRoutes);
  await localApp.ready();
  return localApp;
}

describe("approvalWorkflowRoutes", () => {
  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterAll(async () => {
    await app.close();
  });

  describe("POST /approval-workflows", () => {
    it("answers 201 with the creation's result when the use case succeeds", async () => {
      useCases.create.execute.mockResolvedValue(ok({ workflowId: WORKFLOW_ID }));

      const res = await app.inject({
        method: "POST",
        url: "/approval-workflows",
        headers: { authorization: makeBearer() },
        payload: makeCreateBody(),
      });

      expect(res.statusCode).toBe(201);
      expect(JSON.parse(res.body)).toEqual({ ok: true, data: { workflowId: WORKFLOW_ID } });
    });

    it.each([
      [USE_CASE_ERRORS.VALIDATION_FAILED, 400],
      [USE_CASE_ERRORS.CONFLICT, 409],
      [USE_CASE_ERRORS.INTERNAL_ERROR, 500],
    ])("answers the registry's status for a %s failure", async (code, status) => {
      useCases.create.execute.mockResolvedValue(makeFailure(code));

      const res = await app.inject({
        method: "POST",
        url: "/approval-workflows",
        headers: { authorization: makeBearer() },
        payload: makeCreateBody(),
      });

      expect(findErrorDefinition(code)?.status).toBe(status);
      expect(res.statusCode).toBe(status);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: `failed with ${code}` });
    });
  });

  describe("PATCH /approval-workflows/:id", () => {
    it("answers 200 with updated true when the use case succeeds", async () => {
      useCases.update.execute.mockResolvedValue(ok(undefined));

      const res = await app.inject({
        method: "PATCH",
        url: `/approval-workflows/${WORKFLOW_ID}`,
        headers: { authorization: makeBearer() },
        payload: makeUpdateBody(),
      });

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ ok: true, data: { updated: true } });
      expect(useCases.update.execute).toHaveBeenCalledWith({
        workflowId: WORKFLOW_ID,
        accountId: ACCOUNT_ID,
        name: "Renamed review",
      });
    });

    it.each([
      [USE_CASE_ERRORS.NOT_FOUND, 404],
      [USE_CASE_ERRORS.FORBIDDEN, 403],
      [USE_CASE_ERRORS.VALIDATION_FAILED, 400],
      [USE_CASE_ERRORS.INTERNAL_ERROR, 500],
    ])("answers the registry's status for a %s failure", async (code, status) => {
      useCases.update.execute.mockResolvedValue(makeFailure(code));

      const res = await app.inject({
        method: "PATCH",
        url: `/approval-workflows/${WORKFLOW_ID}`,
        headers: { authorization: makeBearer() },
        payload: makeUpdateBody(),
      });

      expect(findErrorDefinition(code)?.status).toBe(status);
      expect(res.statusCode).toBe(status);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: `failed with ${code}` });
    });
  });

  describe("DELETE /approval-workflows/:id", () => {
    it("answers 200 with deleted true when the use case succeeds", async () => {
      useCases.remove.execute.mockResolvedValue(ok(undefined));

      const res = await app.inject({
        method: "DELETE",
        url: `/approval-workflows/${WORKFLOW_ID}`,
        headers: { authorization: makeBearer() },
      });

      expect(res.statusCode).toBe(200);
      expect(JSON.parse(res.body)).toEqual({ ok: true, data: { deleted: true } });
      expect(useCases.remove.execute).toHaveBeenCalledWith({
        workflowId: WORKFLOW_ID,
        accountId: ACCOUNT_ID,
      });
    });

    it.each([
      [USE_CASE_ERRORS.NOT_FOUND, 404],
      [USE_CASE_ERRORS.FORBIDDEN, 403],
      [USE_CASE_ERRORS.CONFLICT, 409],
      [USE_CASE_ERRORS.INTERNAL_ERROR, 500],
    ])("answers the registry's status for a %s failure", async (code, status) => {
      useCases.remove.execute.mockResolvedValue(makeFailure(code));

      const res = await app.inject({
        method: "DELETE",
        url: `/approval-workflows/${WORKFLOW_ID}`,
        headers: { authorization: makeBearer() },
      });

      expect(findErrorDefinition(code)?.status).toBe(status);
      expect(res.statusCode).toBe(status);
      expect(JSON.parse(res.body)).toEqual({ ok: false, error: `failed with ${code}` });
    });
  });

  describe("the Organization of a request", () => {
    const own = expect.objectContaining({ accountId: ACCOUNT_ID });

    it("creates in the signed-in Member's Organization when the body names another", async () => {
      useCases.create.execute.mockResolvedValue(ok({ workflowId: WORKFLOW_ID }));

      const res = await app.inject({
        method: "POST",
        url: "/approval-workflows",
        headers: { authorization: makeBearer() },
        payload: makeCreateBody({ accountId: OTHER_ACCOUNT_ID }),
      });

      expect(res.statusCode).toBe(201);
      expect(useCases.create.execute).toHaveBeenCalledWith(own);
    });

    it.each([
      ["PATCH", useCases.update, makeUpdateBody({ accountId: OTHER_ACCOUNT_ID })],
      ["DELETE", useCases.remove, { accountId: OTHER_ACCOUNT_ID }],
    ] as const)(
      "acts in the signed-in Member's Organization when the body of %s names another",
      async (method, useCase, payload) => {
        useCase.execute.mockResolvedValue(ok(undefined));

        const res = await app.inject({
          method,
          url: `/approval-workflows/${WORKFLOW_ID}`,
          headers: { authorization: makeBearer() },
          payload,
        });

        expect(res.statusCode).toBe(200);
        expect(useCase.execute).toHaveBeenCalledWith(own);
      }
    );

    it.each([
      ["the list", "/approval-workflows", { workflows: [{ id: WORKFLOW_ID }] }],
      ["one workflow", `/approval-workflows/${WORKFLOW_ID}`, { workflow: { id: WORKFLOW_ID } }],
    ])(
      "reads %s in the signed-in Member's Organization, named in the query or not",
      async (_case, url, data) => {
        useCases.list.execute.mockResolvedValue(ok([{ id: WORKFLOW_ID }]));
        const read = (query: string) =>
          app.inject({
            method: "GET",
            url: `${url}${query}`,
            headers: { authorization: makeBearer() },
          });

        const plain = await read("");
        const naming = await read(`?accountId=${OTHER_ACCOUNT_ID}`);

        expect(plain.json()).toEqual({ ok: true, data });
        expect(naming.json()).toEqual(plain.json());
        expect(useCases.list.execute.mock.calls).toEqual([
          [{ accountId: ACCOUNT_ID }],
          [{ accountId: ACCOUNT_ID }],
        ]);
      }
    );
  });

  describe("authentication", () => {
    it.each([
      ["POST", "/approval-workflows", makeCreateBody()],
      ["PATCH", `/approval-workflows/${WORKFLOW_ID}`, makeUpdateBody()],
      ["DELETE", `/approval-workflows/${WORKFLOW_ID}`, {}],
    ] as const)(
      "answers 401 to %s %s without a token and runs no use case",
      async (method, url, payload) => {
        const res = await app.inject({ method, url, payload });

        expect(res.statusCode).toBe(401);
        expect(useCases.create.execute).not.toHaveBeenCalled();
        expect(useCases.update.execute).not.toHaveBeenCalled();
        expect(useCases.remove.execute).not.toHaveBeenCalled();
      }
    );
  });
});
