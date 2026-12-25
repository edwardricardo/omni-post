#!/usr/bin/env tsx
/**
 * @file templateRoutes.actions.test.ts
 * @description Tests for Template Routes - POST /projects/:projectId/templates/:templateId/duplicate
 * @layer infrastructure
 */
import "./templateRoutes.env-setup.js";
import { describe, it, beforeAll, afterAll, expect, vi } from "vitest";

vi.mock("../../src/auth/customerAuthMiddleware.js", () => ({
  requireClientAuth: async (request: { customerUser?: { id: string; accountId: string } }) => {
    request.customerUser = { id: "member-1", accountId: "account-1" };
  },
}));
import { FastifyInstance } from "fastify";
import {
  createTestApp,
  mockTemplateService,
  projectId,
  templateId,
} from "./templateRoutes.test-helpers.js";

describe("Template Routes - POST /projects/:projectId/templates/:templateId/duplicate", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it("should duplicate template with new name", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/templates/${templateId}/duplicate`,
      payload: {
        name: "Duplicated Template",
      },
    });

    const body = JSON.parse(response.body);

    expect(response.statusCode).toBe(201);
    expect(body.ok).toBe(true);
  });

  it("should reject duplicate without name", async () => {
    const response = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/templates/${templateId}/duplicate`,
      payload: {},
    });

    expect(response.statusCode).toBe(400);
  });

  it("should return 404 when source template not found", async () => {
    mockTemplateService.duplicateTemplate.mockImplementationOnce(async () => ({
      ok: true,
      value: null,
    }));

    const response = await app.inject({
      method: "POST",
      url: `/projects/${projectId}/templates/${templateId}/duplicate`,
      payload: {
        name: "Copy",
      },
    });

    expect(response.statusCode).toBe(404);
  });
});
