/**
 * @file aiRoutes.test-helpers.ts
 * @description Test helpers for ai routes test helpers
 * @layer infrastructure
 */
import Fastify, { FastifyInstance } from "fastify";
import { vi } from "vitest";
import aiRoutes from "../../src/ai/routes.js";
import { createRouteTestContainer } from "./helpers/testContainer.js";
import { TOKENS } from "../../src/infrastructure/container/types.js";
import { prisma } from "@infra/prisma";
import { ok } from "@shared/types";

// Create a standalone mock object that satisfies AIService's public interface.
// The real class requires an AiRequestService in its constructor, which is
// unavailable in unit tests — we only need the method stubs for spyOn.
const aiService = {
  generateContent: vi.fn(),
};

/**
 * @description Builds a Fastify app with the AI routes registered under `/ai` and the shared
 *              `aiService` double bound to `TOKENS.AIService` in a route test container.
 * @returns The app, ready for `inject`
 */
export async function createTestApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });

  const container = createRouteTestContainer({ prisma });
  container.registerInstance(TOKENS.AIService, aiService);
  container.registerInstance(TOKENS.GetBrandVoiceQuery, { execute: async () => ok(null) });
  app.decorate("container", container);

  await app.register(aiRoutes, { prefix: "/ai" });
  return app;
}

export const mockGenerateResponse = {
  success: true,
  content: "Generated content here",
  metadata: { provider: "openai", latency: 100 },
};

/**
 * @description Gives the `aiService` double an implementation that resolves to its default mock
 *              response, or to the override given for that method.
 * @param service - The aiService double to set up
 * @param overrides - Optional per-method implementations that replace the defaults
 */
export function setupAiServiceMocks(
  service: typeof aiService,
  overrides?: Partial<Record<"generateContent", (...args: unknown[]) => unknown>>
): void {
  service.generateContent.mockImplementation(
    overrides?.generateContent ?? (async () => mockGenerateResponse)
  );
}

export { aiService };
