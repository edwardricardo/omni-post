/**
 * @file perplexity.advanced.test.ts
 * @description HTTP-faithful tests for PerplexityProvider structured
 *              generation and plain-text error handling. Intercepts the real Perplexity
 *              chat-completions wire via MSW and asserts the adapter emits a
 *              `json_schema` response_format and schema-validates the reply.
 * @layer infrastructure
 */
import { describe, it, beforeEach, expect } from "vitest";
import { PerplexityProvider } from "../../../src/ai/providers/perplexity.js";
import { triageSpec } from "../../../src/ai/structuredSchemas.js";
import type { AIMessage } from "../../../src/ai/types.js";
import { mockConfig } from "./perplexity.test-helpers.js";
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

describe("PerplexityProvider - Structured Generation", () => {
  let provider: PerplexityProvider;

  beforeEach(() => {
    provider = new PerplexityProvider(mockConfig);
  });

  it("returns the schema-validated value when the model responds on-contract", async () => {
    aiWireServer.use(http.post(AI_ENDPOINTS.perplexity, () => openAiChatResponse(triagePayload)));

    const result = await provider.generateStructured(messages, triageSpec);

    expect(result.priority).toBe("HIGH");
    expect(result.suggestedReplies.length).toBe(3);
  });

  it("sends a json_schema response_format named for the spec", async () => {
    let sentBody: Record<string, unknown> = {};
    aiWireServer.use(
      http.post(AI_ENDPOINTS.perplexity, async ({ request }) => {
        sentBody = (await request.json()) as Record<string, unknown>;
        return openAiChatResponse(triagePayload);
      })
    );

    await provider.generateStructured(messages, triageSpec);

    const responseFormat = sentBody.response_format as {
      type: string;
      json_schema: { name: string };
    };
    expect(responseFormat.type).toBe("json_schema");
    expect(responseFormat.json_schema.name).toBe("inbox_triage");
  });

  it("throws a structured-generation error when the API rejects the request", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.perplexity, () =>
        HttpResponse.json({ error: "bad request" }, { status: 400 })
      )
    );

    await expect(provider.generateStructured(messages, triageSpec)).rejects.toThrow(
      /Perplexity API error: 400/
    );
  });
});

describe("PerplexityProvider - Plain Text Error Handling", () => {
  let provider: PerplexityProvider;

  beforeEach(() => {
    provider = new PerplexityProvider(mockConfig);
  });

  it("surfaces the HTTP status when the API returns a rate-limit error", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.perplexity, () => new HttpResponse(null, { status: 429 }))
    );

    await expect(provider.generateText([{ role: "user", content: "Test" }])).rejects.toThrow(
      /Perplexity API error: 429/
    );
  });

  it("surfaces the HTTP status when the API returns a server error", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.perplexity, () => new HttpResponse(null, { status: 500 }))
    );

    await expect(provider.generateText([{ role: "user", content: "Test" }])).rejects.toThrow(
      /Perplexity API error: 500/
    );
  });

  it("returns an empty string when the API yields no choices", async () => {
    aiWireServer.use(http.post(AI_ENDPOINTS.perplexity, () => HttpResponse.json({ choices: [] })));

    const result = await provider.generateText([{ role: "user", content: "Test" }]);
    expect(result).toBe("");
  });

  it("wraps a non-JSON body into a generation error", async () => {
    aiWireServer.use(
      http.post(
        AI_ENDPOINTS.perplexity,
        () => new HttpResponse("not json", { headers: { "content-type": "text/plain" } })
      )
    );

    await expect(provider.generateText([{ role: "user", content: "Test" }])).rejects.toThrow(
      /Perplexity generation failed/
    );
  });
});
