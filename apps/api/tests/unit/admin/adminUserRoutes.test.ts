/**
 * @file adminUserRoutes.test.ts
 * @description Handler-level unit tests of the administrators' write routes: the actor each use
 *              case receives is the session's administrator whatever the body names, each refusal
 *              keeps its status and text, and a failure answers 500 without logging what the data
 *              layer said.
 * @layer infrastructure
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import { AUTH_ERRORS, COMMON_ERRORS, err, ok } from "@shared/types";
import { UseCaseError } from "@core/application/UseCase.js";
import { adminUserRoutes } from "../../../src/admin/adminUserRoutes.js";

const { logged } = vi.hoisted(() => ({ logged: [] as unknown[] }));

vi.mock("../../../src/lib/logger.js", () => {
  const write = (...line: unknown[]) => void logged.push(line);
  const logger = { info: write, warn: write, error: write, debug: write };
  return { logger, createLogger: () => logger };
});

const ACTOR_ID = "admin-actor";
const TARGET_ID = "admin-target";
const STORED_HASH = "$argon2id$fixture-hash";

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

/** The four use cases as doubles, each answering what the case gives it. */
function makeManagement() {
  const target = {
    id: TARGET_ID,
    email: "target@example.com",
    name: "Target",
    role: "ADMIN",
    isActive: true,
  };
  return {
    createAdministrator: {
      execute: vi
        .fn()
        .mockResolvedValue(ok({ administrator: target, temporaryPassword: "fixture-temporary" })),
    },
    updateAdministrator: { execute: vi.fn().mockResolvedValue(ok(target)) },
    deactivateAdministrator: { execute: vi.fn().mockResolvedValue(ok(target)) },
    reactivateAdministrator: { execute: vi.fn().mockResolvedValue(ok(target)) },
  };
}

type Management = ReturnType<typeof makeManagement>;

/** Registers the plugin on a collector and sends one request to the route's handler. */
async function send(
  management: Management,
  route: string,
  { body = {}, signedIn = true }: { body?: object; signedIn?: boolean } = {}
): Promise<{ status: number; body: unknown }> {
  const handlers = new Map<string, Handler>();
  const collect = (method: string) => (url: string, _options: unknown, handler: Handler) =>
    handlers.set(`${method} ${url}`, handler);
  await adminUserRoutes(
    {
      container: { resolve: () => ({}) },
      get: collect("GET"),
      post: collect("POST"),
      put: collect("PUT"),
    } as never,
    management
  );

  const answer = { status: 200, body: undefined as unknown };
  const reply = {
    code: (status: number) => {
      answer.status = status;
      return reply;
    },
    headers: () => reply,
    type: () => reply,
    send: (sent: unknown) => {
      answer.body = sent;
      return reply;
    },
  };
  const log = { warn: () => {}, error: () => {}, info: () => {}, debug: () => {} };
  const request = {
    id: "request-1",
    method: "POST",
    url: route,
    ip: "127.0.0.1",
    socket: { destroyed: false, remoteAddress: "127.0.0.1" },
    raw: {},
    params: { id: TARGET_ID },
    body,
    log,
    ...(signedIn && { auth: { user: { id: ACTOR_ID, role: "SUPER_ADMIN" } } }),
  };
  await handlers.get(route)!(request as never, reply as never);
  return answer;
}

const CREATE_BODY = { email: "new@example.com", name: "New", role: "SUPPORT" };

const WRITES = [
  { route: "POST /admin/users", useCase: "createAdministrator", body: CREATE_BODY },
  { route: "PUT /admin/users/:id", useCase: "updateAdministrator", body: { name: "New" } },
  { route: "POST /admin/users/:id/deactivate", useCase: "deactivateAdministrator", body: {} },
  { route: "POST /admin/users/:id/activate", useCase: "reactivateAdministrator", body: {} },
] as const;

describe("adminUserRoutes writes", () => {
  beforeEach(() => {
    logged.length = 0;
  });

  it.each(WRITES)(
    "passes the session's administrator as the actor of $route, whatever the body names",
    async ({ route, useCase, body }) => {
      const management = makeManagement();

      await send(management, route, { body: { ...body, actorId: "someone-else" } });

      expect(management[useCase].execute).toHaveBeenCalledTimes(1);
      expect(management[useCase].execute.mock.calls[0]?.[0]).toMatchObject({ actorId: ACTOR_ID });
    }
  );

  it.each(WRITES)("answers 401 to $route when the request has no principal", async (write) => {
    const management = makeManagement();

    const answer = await send(management, write.route, { body: write.body, signedIn: false });

    expect(answer.status).toBe(401);
    expect(management[write.useCase].execute).not.toHaveBeenCalled();
  });

  it.each([
    [WRITES[0], COMMON_ERRORS.CONFLICT, 409, "An admin user with this email already exists"],
    [WRITES[0], COMMON_ERRORS.VALIDATION_FAILED, 400, "Invalid role: SUPPORT"],
    [WRITES[1], COMMON_ERRORS.CONFLICT, 409, "An admin user with this email already exists"],
    [WRITES[1], COMMON_ERRORS.VALIDATION_FAILED, 400, "Invalid role: undefined"],
    [WRITES[1], COMMON_ERRORS.NOT_FOUND, 404, "Admin user not found"],
    [WRITES[2], COMMON_ERRORS.NOT_FOUND, 404, "Admin user not found"],
    [WRITES[2], COMMON_ERRORS.CONFLICT, 400, "User is already inactive"],
    [WRITES[2], COMMON_ERRORS.FORBIDDEN, 400, "Cannot deactivate the last active SUPER_ADMIN"],
    [WRITES[3], COMMON_ERRORS.NOT_FOUND, 404, "Admin user not found"],
    [WRITES[3], COMMON_ERRORS.CONFLICT, 400, "User is already active"],
  ] as const)(
    "answers $0.route refused with $1.code by status $2",
    async ({ route, useCase, body }, definition, status, message) => {
      const management = makeManagement();
      management[useCase].execute.mockResolvedValue(err(UseCaseError.of(definition)));

      const answer = await send(management, route, { body });

      expect(answer).toEqual({ status, body: { ok: false, error: message } });
    }
  );

  it("answers 500 and logs the failure's code, never the data layer's message", async () => {
    const management = makeManagement();
    const cause = new Error(`fixture: could not write { passwordHash: "${STORED_HASH}" }`);
    management.createAdministrator.execute.mockResolvedValue(
      err(UseCaseError.of(AUTH_ERRORS.ADMINISTRATOR_CREATE_FAILED, { cause }))
    );

    const answer = await send(management, "POST /admin/users", { body: CREATE_BODY });

    expect(answer).toEqual({ status: 500, body: { ok: false, error: "Internal server error" } });
    const lines = JSON.stringify(logged);
    expect(lines).toContain("ADMINISTRATOR_CREATE_FAILED");
    expect(lines).not.toContain(STORED_HASH);
  });
});
