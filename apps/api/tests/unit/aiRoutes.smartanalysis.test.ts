/**
 * @file aiRoutes.smartanalysis.test.ts
 * @description Tests for aiRoutes - error handling and input handling through POST /ai/generate,
 *              and that DELETE /ai/cache answers 404
 * @layer infrastructure
 */
import { describe, it, beforeAll, afterAll, beforeEach, vi, expect } from "vitest";

vi.mock("../../src/auth/customerAuthMiddleware.js", () => ({
  requireClientAuth: async (request: { customerUser?: { id: string; accountId: string } }) => {
    request.customerUser = { id: "member-1", accountId: "account-1" };
  },
}));

import type { FastifyInstance } from "fastify";
import {
  createTestApp,
  aiService,
  mockGenerateResponse,
  setupAiServiceMocks,
} from "./aiRoutes.test-helpers.js";

let app: FastifyInstance;

describe("aiRoutes - DELETE /ai/cache", () => {
  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(() => {
    setupAiServiceMocks(aiService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("answers 404 to DELETE /ai/cache", async () => {
    const response = await app.inject({ method: "DELETE", url: "/ai/cache" });

    expect(response.statusCode).toBe(404);
  });
});

describe("aiRoutes - Error Handling", () => {
  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(() => {
    setupAiServiceMocks(aiService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("should return 500 for unexpected service errors", async (_t) => {
    vi.spyOn(aiService, "generateContent").mockImplementation(async () => {
      throw new Error("Unexpected error");
    });

    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ role: "user", content: "Test" }],
      },
    });

    expect(response.statusCode).toBe(500);
    const body = JSON.parse(response.body);
    expect(body.ok).toBe(false);
  });

  it("should handle malformed JSON gracefully", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: "invalid json",
      headers: {
        "content-type": "application/json",
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it("should reject requests with invalid content-type", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: "content=test&type=sentiment",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
      },
    });

    expect(response.statusCode).toBe(415);
    expect(JSON.parse(response.body)).toMatchObject({ code: "FST_ERR_CTP_INVALID_MEDIA_TYPE" });
  });
});

describe("aiRoutes - Input Sanitization", () => {
  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(() => {
    setupAiServiceMocks(aiService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("should handle very long content strings", async () => {
    const longContent = "a".repeat(100000);
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ role: "user", content: longContent }],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true, data: mockGenerateResponse });
  });

  it("should handle special characters in content", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [
          { role: "user", content: "Test with special chars: <script>alert('xss')</script>" },
        ],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true, data: mockGenerateResponse });
  });

  it("should handle unicode characters", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ role: "user", content: "東京 Ω 🎉" }],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ ok: true, data: mockGenerateResponse });
  });
});
