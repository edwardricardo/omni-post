/**
 * @file gemini.analysis.test.ts
 * @description HTTP-faithful tests for GeminiProvider structured
 *              generation. Intercepts the real Google GenAI generateContent
 *              wire via MSW and asserts the adapter requests native JSON
 *              (`responseMimeType`) and schema-validates the candidate text.
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import { GeminiProvider } from "../../../src/ai/providers/gemini.js";
import { triageSpec } from "../../../src/ai/structuredSchemas.js";
import type { AIMessage } from "../../../src/ai/types.js";
import { mockConfig } from "./gemini.test-helpers.js";
import {
  AI_ENDPOINTS,
  aiWireServer,
  geminiResponse,
  http,
  HttpResponse,
  useAiWireServer,
} from "./msw/aiWireServer.js";

useAiWireServer();

const messages: AIMessage[] = [
  { role: "system", content: "You triage inbox messages." },
  { role: "user", content: "This is disappointing" },
];

const triagePayload = {
  priority: "HIGH",
  sentimentScore: -0.4,
  suggestedReplies: ["Sorry about that", "We are on it", "Thank you"],
};

describe("GeminiProvider - Structured Generation", () => {
  let provider: GeminiProvider;

  beforeEach(() => {
    provider = new GeminiProvider(mockConfig);
  });

  it("returns the schema-validated value when the model responds on-contract", async () => {
    aiWireServer.use(http.post(AI_ENDPOINTS.gemini, () => geminiResponse(triagePayload)));

    const result = await provider.generateStructured(messages, triageSpec);

    expect(result.priority).toBe("HIGH");
    expect(result.suggestedReplies.length).toBe(3);
  });

  it("requests native JSON output on the wire", async () => {
    let rawBody = "";
    aiWireServer.use(
      http.post(AI_ENDPOINTS.gemini, async ({ request }) => {
        rawBody = JSON.stringify(await request.json());
        return geminiResponse(triagePayload);
      })
    );

    await provider.generateStructured(messages, triageSpec);

    expect(rawBody.includes("application/json")).toBeTruthy();
  });

  it("throws a structured-generation error when the candidate text is not JSON", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.gemini, () =>
        HttpResponse.json({
          candidates: [
            { content: { parts: [{ text: "Not JSON at all" }], role: "model" }, index: 0 },
          ],
        })
      )
    );

    await expect(provider.generateStructured(messages, triageSpec)).rejects.toThrow(
      /Gemini structured generation failed/
    );
  });

  it("throws a structured-generation error when the API rejects the request", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.gemini, () =>
        HttpResponse.json({ error: { message: "bad request" } }, { status: 400 })
      )
    );

    await expect(provider.generateStructured(messages, triageSpec)).rejects.toThrow(
      /Gemini structured generation failed/
    );
  });
});
