/**
 * @file gemini.advanced.test.ts
 * @description HTTP-faithful tests for GeminiProvider plain-text error
 *              handling. Intercepts the real Google GenAI generateContent wire via MSW.
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import { GeminiProvider } from "../../../src/ai/providers/gemini.js";
import { mockConfig } from "./gemini.test-helpers.js";
import {
  AI_ENDPOINTS,
  aiWireServer,
  http,
  HttpResponse,
  useAiWireServer,
} from "./msw/aiWireServer.js";

useAiWireServer();

describe("GeminiProvider - Plain Text Error Handling", () => {
  let provider: GeminiProvider;

  beforeEach(() => {
    provider = new GeminiProvider(mockConfig);
  });

  it("wraps an API error into an AppError on plain-text generation", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.gemini, () =>
        HttpResponse.json({ error: { message: "Invalid API key" } }, { status: 400 })
      )
    );

    await expect(provider.generateText([{ role: "user", content: "Test" }])).rejects.toThrow(
      /Gemini generation failed/
    );
  });

  it("returns an empty string when the response has no candidates", async () => {
    aiWireServer.use(http.post(AI_ENDPOINTS.gemini, () => HttpResponse.json({})));

    const result = await provider.generateText([{ role: "user", content: "Test" }]);
    expect(result).toBe("");
  });
});
