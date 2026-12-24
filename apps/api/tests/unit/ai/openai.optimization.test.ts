/**
 * @file openai.optimization.test.ts
 * @description HTTP-faithful tests for OpenAIProvider structured generation plus
 *              plain-text error handling. Intercepts the real OpenAI chat-completions wire via
 *              MSW and asserts the adapter emits a strict JSON-schema
 *              `response_format` and schema-validates the response.
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import { OpenAIProvider } from "../../../src/ai/providers/openai.js";
import { triageSpec } from "../../../src/ai/structuredSchemas.js";
import type { AIMessage } from "../../../src/ai/types.js";
import { mockConfig } from "./openai.test-helpers.js";
import {
  AI_ENDPOINTS,
  aiWireServer,
  http,
  HttpResponse,
  openAiChatResponse,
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

describe("OpenAIProvider - Structured Generation", () => {
  let provider: OpenAIProvider;

  beforeEach(() => {
    provider = new OpenAIProvider(mockConfig);
  });

  it("returns the schema-validated value when the model responds on-contract", async () => {
    aiWireServer.use(http.post(AI_ENDPOINTS.openai, () => openAiChatResponse(triagePayload)));

    const result = await provider.generateStructured(messages, triageSpec);

    expect(result.priority).toBe("HIGH");
    expect(result.suggestedReplies.length).toBe(3);
  });

  it("sends a strict json_schema response_format with the spec name", async () => {
    let sentBody: Record<string, unknown> = {};
    aiWireServer.use(
      http.post(AI_ENDPOINTS.openai, async ({ request }) => {
        sentBody = (await request.json()) as Record<string, unknown>;
        return openAiChatResponse(triagePayload);
      })
    );

    await provider.generateStructured(messages, triageSpec);

    const responseFormat = sentBody.response_format as {
      type: string;
      json_schema: { name: string; strict: boolean };
    };
    expect(responseFormat.type).toBe("json_schema");
    expect(responseFormat.json_schema.name).toBe("inbox_triage");
    expect(responseFormat.json_schema.strict).toBe(true);
  });

  it("throws a structured-generation error when the API rejects the request", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.openai, () =>
        HttpResponse.json({ error: { message: "Bad request" } }, { status: 400 })
      )
    );

    await expect(provider.generateStructured(messages, triageSpec)).rejects.toThrow(
      /OpenAI structured generation failed/
    );
  });
});

describe("OpenAIProvider - Plain Text Error Handling", () => {
  let provider: OpenAIProvider;

  beforeEach(() => {
    provider = new OpenAIProvider(mockConfig);
  });

  it("wraps an API error into an AppError on plain-text generation", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.openai, () =>
        HttpResponse.json({ error: { message: "Invalid API key" } }, { status: 400 })
      )
    );

    await expect(provider.generateText([{ role: "user", content: "Test" }])).rejects.toThrow(
      /OpenAI generation failed/
    );
  });

  it("returns an empty string when the API yields no choices", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.openai, () =>
        HttpResponse.json({
          id: "chatcmpl-test",
          object: "chat.completion",
          created: 0,
          model: "test-model",
          choices: [],
          usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        })
      )
    );

    const result = await provider.generateText([{ role: "user", content: "Test" }]);
    expect(result).toBe("");
  });
});
