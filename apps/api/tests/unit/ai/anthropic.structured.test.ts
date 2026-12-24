/**
 * @file anthropic.structured.test.ts
 * @description HTTP-faithful tests for AnthropicProvider structured generation.
 *              Intercepts the real Anthropic messages wire via MSW and
 *              asserts the adapter forces single-tool use and
 *              schema-validates the returned tool input.
 * @layer infrastructure
 */
import { context, propagation, trace, type Tracer } from "@opentelemetry/api";
import { afterEach, describe, it, beforeEach, expect, vi } from "vitest";
import { AnthropicProvider } from "../../../src/ai/providers/anthropic.js";
import { triageSpec } from "../../../src/ai/structuredSchemas.js";
import type { AIMessage, AIProviderConfig } from "../../../src/ai/types.js";
import {
  AI_ENDPOINTS,
  aiWireServer,
  anthropicToolResponse,
  http,
  HttpResponse,
  useAiWireServer,
} from "./msw/aiWireServer.js";

useAiWireServer();

const mockConfig: AIProviderConfig = {
  apiKey: "test-anthropic-api-key",
  model: "claude-sonnet-4-6",
  timeout: 30000,
  retries: 3,
  rateLimit: {
    requestsPerMinute: 60,
    tokensPerMinute: 100000,
    requestsPerDay: 1000,
    tokensPerDay: 1000000,
  },
};

const messages: AIMessage[] = [
  { role: "system", content: "You triage inbox messages." },
  { role: "user", content: "This is disappointing" },
];

const triagePayload = {
  priority: "HIGH",
  sentimentScore: -0.4,
  suggestedReplies: ["Sorry about that", "We are on it", "Thank you"],
};

describe("AnthropicProvider - Structured Generation", () => {
  let provider: AnthropicProvider;

  beforeEach(() => {
    provider = new AnthropicProvider(mockConfig);
  });

  it("returns the schema-validated value from the tool_use input", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.anthropic, () => anthropicToolResponse("inbox_triage", triagePayload))
    );

    const result = await provider.generateStructured(messages, triageSpec);

    expect(result.sentimentScore).toBe(-0.4);
    expect(result.priority).toBe("HIGH");
  });

  it("forces single-tool use named for the spec on the wire", async () => {
    let sentBody: {
      tools: Array<{ name: string }>;
      tool_choice: { type: string; name: string };
    } = { tools: [], tool_choice: { type: "", name: "" } };
    aiWireServer.use(
      http.post(AI_ENDPOINTS.anthropic, async ({ request }) => {
        sentBody = (await request.json()) as typeof sentBody;
        return anthropicToolResponse("inbox_triage", triagePayload);
      })
    );

    await provider.generateStructured(messages, triageSpec);

    expect(sentBody.tools[0]?.name).toBe("inbox_triage");
    expect(sentBody.tool_choice.type).toBe("tool");
    expect(sentBody.tool_choice.name).toBe("inbox_triage");
  });

  it("throws a structured-generation error when the API rejects the request", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.anthropic, () =>
        HttpResponse.json({ type: "error", error: { message: "bad request" } }, { status: 400 })
      )
    );

    await expect(provider.generateStructured(messages, triageSpec)).rejects.toThrow(
      /Anthropic structured generation failed/
    );
  });

  it("throws a structured-generation error when no tool_use block is returned", async () => {
    aiWireServer.use(
      http.post(AI_ENDPOINTS.anthropic, () =>
        HttpResponse.json({
          id: "msg_test",
          type: "message",
          role: "assistant",
          model: "test-model",
          content: [{ type: "text", text: "I cannot do that" }],
          stop_reason: "end_turn",
          usage: { input_tokens: 0, output_tokens: 0 },
        })
      )
    );

    await expect(provider.generateStructured(messages, triageSpec)).rejects.toThrow(
      /no tool_use block/
    );
  });
});

describe("AnthropicProvider - the request on the wire", () => {
  interface Sent {
    body: Record<string, unknown>;
    headers: Headers;
  }

  /** Answers one call and returns what it sent. */
  async function sentBy(call: (provider: AnthropicProvider) => Promise<unknown>): Promise<Sent> {
    const sent: Sent[] = [];
    aiWireServer.use(
      http.post(AI_ENDPOINTS.anthropic, async ({ request }) => {
        sent.push({
          body: (await request.json()) as Record<string, unknown>,
          headers: request.headers,
        });
        return anthropicToolResponse("inbox_triage", triagePayload);
      })
    );
    await call(new AnthropicProvider(mockConfig));
    const [only] = sent;
    if (only === undefined || sent.length !== 1)
      throw new Error(`${sent.length} requests were sent`);
    return only;
  }

  it.each([
    [
      "text",
      (provider: AnthropicProvider) =>
        provider.generateText([{ role: "user", content: "hi" }], { temperature: 0.2 }),
    ],
    [
      "structured",
      (provider: AnthropicProvider) =>
        provider.generateStructured(
          [{ role: "user", content: "hi" }],
          { name: "inbox_triage", jsonSchema: { type: "object" }, parse: (raw) => raw },
          { temperature: 0.3 }
        ),
    ],
  ])(
    "sends no sampling setting in a %s request, which the API refuses even at its default",
    async (_kind: string, call: (provider: AnthropicProvider) => Promise<unknown>) => {
      const { body } = await sentBy(call);

      expect(Object.keys(body)).toEqual(
        expect.arrayContaining(["model", "max_tokens", "messages"])
      );
      expect(body).not.toHaveProperty("temperature");
      expect(body).not.toHaveProperty("top_p");
      expect(body).not.toHaveProperty("top_k");
    }
  );

  it("sends the key of the configuration to the API", async () => {
    const { headers } = await sentBy((provider) =>
      provider.generateStructured(messages, triageSpec)
    );

    expect(headers.get("authorization")).toBe(`Bearer ${mockConfig.apiKey}`);
  });

  describe("in a process that traces", () => {
    const startSpan = vi.fn<Tracer["startSpan"]>(() =>
      trace.wrapSpanContext({ traceId: "a".repeat(32), spanId: "b".repeat(16), traceFlags: 1 })
    );

    beforeEach(() => {
      vi.clearAllMocks();
      trace.setGlobalTracerProvider({
        getTracer: () => ({ startSpan, startActiveSpan: vi.fn() }),
      });
      propagation.setGlobalPropagator({
        inject: (current, carrier, setter) => {
          const span = trace.getSpanContext(current);
          if (span) setter.set(carrier, "traceparent", `00-${span.traceId}-${span.spanId}-01`);
        },
        extract: (current) => current,
        fields: () => ["traceparent"],
      });
    });

    afterEach(() => {
      trace.disable();
      propagation.disable();
      context.disable();
    });

    it("hands Claude no trace context and records no span of the request", async () => {
      const { headers } = await sentBy((provider) =>
        provider.generateStructured(messages, triageSpec)
      );

      expect(headers.get("traceparent")).toBeNull();
      expect(startSpan).toHaveBeenCalledTimes(0);
    });
  });
});
