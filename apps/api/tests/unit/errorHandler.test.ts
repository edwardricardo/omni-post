/**
 * @file errorHandler.test.ts
 * @description The error handler and the not-found handler answer through `sendProblem` with the
 *   logger they were built with, the not-found one with ROUTE_NOT_FOUND; and the body's OpenAPI
 *   component is the problem's schema at the OpenAPI 3.0 target, with a code held to its pattern.
 *   The bodies the handlers send are proved through inject in `errorHandler.inject.test.ts`.
 * @layer infrastructure
 */

import { describe, it, beforeEach, expect, vi } from "vitest";
import pino from "pino";
import { ERROR_CODE_PATTERN, HTTP_ERRORS, RegisteredError } from "@shared/types";
import {
  createErrorHandler,
  createNotFoundHandler,
  PROBLEM_OPENAPI_SCHEMA,
} from "../../src/lib/errors/errorHandler.js";
import { sendProblem } from "../../src/lib/errors/sendProblem.js";
import type { FastifyRequest, FastifyReply } from "fastify";

const { SENT_REPLY } = vi.hoisted(() => ({ SENT_REPLY: { sent: true } }));
vi.mock("../../src/lib/errors/sendProblem.js", () => ({ sendProblem: vi.fn(() => SENT_REPLY) }));

// Mock request
function createMockRequest(overrides: Partial<FastifyRequest> = {}): FastifyRequest {
  return {
    id: "req-123",
    method: "GET",
    url: "/test",
    ip: "127.0.0.1",
    ...overrides,
  } as FastifyRequest;
}

// Mock reply
function createMockReply(): FastifyReply {
  let statusCode = 200;
  let sentPayload: any = null;

  return {
    status: (code: number) => {
      statusCode = code;
      return {
        send: (payload: any) => {
          sentPayload = payload;
          return {} as any;
        },
      } as any;
    },
    getStatusCode: () => statusCode,
    getSentPayload: () => sentPayload,
  } as any;
}

describe("Error Handler - createErrorHandler and createNotFoundHandler", () => {
  const logger = pino({ enabled: false });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("answers whatever is raised through sendProblem, with the logger it was built with", () => {
    const request = createMockRequest();
    const reply = createMockReply();
    const error = new Error("Database connection failed at /internal/path");

    const answered = createErrorHandler(logger)(error, request, reply);

    expect(vi.mocked(sendProblem).mock.calls).toEqual([[request, reply, error, logger]]);
    expect(answered).toBe(SENT_REPLY);
  });

  it("answers a path no route matches with ROUTE_NOT_FOUND through sendProblem, with the logger it was built with", () => {
    const request = createMockRequest();
    const reply = createMockReply();

    const answered = createNotFoundHandler(logger)(request, reply);

    expect(vi.mocked(sendProblem).mock.calls).toEqual([
      [request, reply, RegisteredError.of(HTTP_ERRORS.ROUTE_NOT_FOUND), logger],
    ]);
    expect(vi.mocked(sendProblem).mock.calls[0]?.[2]).toBeInstanceOf(RegisteredError);
    expect(answered).toBe(SENT_REPLY);
  });
});

describe("Error Handler - PROBLEM_OPENAPI_SCHEMA", () => {
  it("publishes every member of the body at the OpenAPI 3.0 target, requires the ones every problem carries, and holds code to a pattern rather than a list", () => {
    const { properties, required, additionalProperties, type } = PROBLEM_OPENAPI_SCHEMA;

    expect([type, additionalProperties]).toEqual(["object", false]);
    expect(PROBLEM_OPENAPI_SCHEMA).not.toHaveProperty("$schema");
    expect(Object.keys(properties ?? {})).toEqual([
      "type",
      "title",
      "status",
      "detail",
      "code",
      "correlationId",
      "timestamp",
      "params",
      "issues",
    ]);
    expect(required).toEqual([
      "type",
      "title",
      "status",
      "detail",
      "code",
      "correlationId",
      "timestamp",
    ]);
    expect(properties?.["code"]).toEqual({
      type: "string",
      maxLength: 63,
      pattern: ERROR_CODE_PATTERN.source,
    });
    expect(properties?.["status"]).toEqual({ type: "integer", minimum: 400, maximum: 599 });
  });
});
