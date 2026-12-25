/**
 * @file aiRoutes.generate.test.ts
 * @description Tests for aiRoutes - POST /ai/generate
 * @layer infrastructure
 */
import { describe, it, beforeAll, afterAll, beforeEach, vi, expect } from "vitest";

vi.mock("../../src/auth/customerAuthMiddleware.js", () => ({
  requireClientAuth: async (request: { customerUser?: { id: string; accountId: string } }) => {
    request.customerUser = { id: "member-1", accountId: "account-1" };
  },
}));

import type { FastifyInstance } from "fastify";
import { createTestApp, aiService, setupAiServiceMocks } from "./aiRoutes.test-helpers.js";

let app: FastifyInstance;

describe("aiRoutes - POST /ai/generate", () => {
  beforeAll(async () => {
    app = await createTestApp();
  });

  beforeEach(() => {
    setupAiServiceMocks(aiService);
  });

  afterAll(async () => {
    await app.close();
  });

  it("should generate content successfully", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ role: "user", content: "Write a tweet about AI" }],
        options: {
          model: "gpt-4",
          maxTokens: 100,
          temperature: 0.7,
        },
      },
    });

    const body = JSON.parse(response.body);

    expect(response.statusCode).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data.success).toBe(true);
    expect(body.data.content).toBe("Generated content here");
    expect(body.data.metadata).toBeTruthy();
  });

  it("should accept minimal payload with messages only", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ role: "user", content: "Test" }],
      },
    });

    expect(response.statusCode).toBe(200);
  });

  it("should accept optional provider parameter", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ role: "user", content: "Test" }],
        provider: "anthropic",
      },
    });

    expect(response.statusCode).toBe(200);
  });

  it("should reject empty messages array", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [],
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it("should reject missing messages field", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        options: { model: "gpt-4" },
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it("should reject invalid message format", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/ai/generate",
      payload: {
        messages: [{ invalid: "field" }],
      },
    });

    expect(response.statusCode).toBe(400);
  });

  it("should handle service errors gracefully", async (_t) => {
    vi.spyOn(aiService, "generateContent").mockImplementation(async () => {
      throw new Error("Service unavailable");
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
});
