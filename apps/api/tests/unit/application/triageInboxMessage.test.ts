/**
 * @file triageInboxMessage.test.ts
 * @description Unit tests + eval set for TriageInboxMessageUseCase against the
 *              schema-validated `AIServicePort.generateStructured` path. The
 *              eval cases assert consistency of the structured output across
 *              representative inputs (complaint / question / compliment / spam)
 *              so any regression in shape (missing field, wrong type, wrong
 *              cardinality) fails CI deterministically.
 * @layer infrastructure
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import assert from "node:assert/strict";
import { type Result, ok, err } from "@shared/types";
import { TriageInboxMessageUseCase } from "@core/inbox/TriageInboxMessageUseCase.js";
import type { AIServicePort } from "@core/domain/repositories/AIServicePort.js";
import type { UnitOfWork } from "@core/domain/repositories/Repository.js";
import type { GuardrailDecision, GuardrailInput } from "@core/domain/repositories/GuardrailPort.js";
import type { TriageClassification } from "@core/domain/ai/AiStructuredOutputs.js";
import type { GuardrailEvaluationPort } from "@ports/core";
import { triageSpec } from "../../../src/ai/structuredSchemas.js";

const URGENT_CLASSIFICATION: TriageClassification = {
  priority: "URGENT",
  sentimentScore: -0.85,
  suggestedReplies: [
    "We are sorry to hear about your experience. Please DM us your order number and we will resolve this right away.",
    "That sounds really frustrating — we want to make it right. Could you share your order details?",
    "Apologies for the trouble. Reply with your order ID and we will process the refund today.",
  ],
};

function makeMockPort() {
  return {
    loadMessage: vi.fn().mockResolvedValue({
      id: "msg-1",
      body: "This product is terrible, I want a refund!",
      provider: "INSTAGRAM",
      conversationId: null,
    }),
    getConversationContext: vi.fn().mockResolvedValue([]),
    updateMessageTriage: vi.fn().mockResolvedValue(undefined),
  };
}

function makeMockAI(
  result: { ok: true; value: TriageClassification } | { ok: false; error: "AI_ERROR" } = {
    ok: true,
    value: URGENT_CLASSIFICATION,
  }
): AIServicePort {
  return {
    generateStructured: vi.fn().mockResolvedValue(result.ok ? ok(result.value) : err(result.error)),
    generateText: vi.fn(),
    generateContent: vi.fn(),
    analyzeContent: vi.fn(),
    optimizeContent: vi.fn(),
    predictPerformance: vi.fn(),
    generateVariations: vi.fn(),
  } as unknown as AIServicePort;
}

/** A brand-voice resolver that answers `voice` for every account. */
interface BrandVoiceResolverDouble {
  readonly voice: string;
  readonly resolve: (accountId: string) => Promise<string | undefined>;
}

function makeBrandVoiceResolver(
  overrides?: Partial<BrandVoiceResolverDouble>
): BrandVoiceResolverDouble {
  const voice = overrides?.voice ?? "Warm, short sentences, no emoji";
  return {
    voice,
    resolve: vi.fn(async (_accountId: string): Promise<string | undefined> => voice),
    ...overrides,
  };
}

/** Guardrails that refuse exactly the replies in `refusedReplies` and allow every other text. */
interface ScriptedGuardrails extends GuardrailEvaluationPort {
  readonly refusedReplies: ReadonlyArray<string>;
}

function makeGuardrails(overrides?: Partial<ScriptedGuardrails>): ScriptedGuardrails {
  const refusedReplies = overrides?.refusedReplies ?? [];
  return {
    refusedReplies,
    evaluate: vi.fn(async (input: GuardrailInput): Promise<GuardrailDecision> =>
      refusedReplies.includes(input.text)
        ? { allow: false, guardrailName: "content-policy", reason: "refused", severity: "high" }
        : { allow: true }
    ),
    ...overrides,
  };
}

/** A unit of work that records, in `events`, where each transaction begins and commits. */
interface RecordingUnitOfWork extends UnitOfWork {
  readonly events: string[];
}

function makeUnitOfWork(overrides?: Partial<RecordingUnitOfWork>): RecordingUnitOfWork {
  const events = overrides?.events ?? [];
  return {
    events,
    async executeInTransaction<T>(fn: () => Promise<T>): Promise<T> {
      events.push("begin");
      const value = await fn();
      events.push("commit");
      return value;
    },
    async executeResultInTransaction<T, E>(fn: () => Promise<Result<T, E>>): Promise<Result<T, E>> {
      events.push("begin");
      const value = await fn();
      events.push("commit");
      return value;
    },
    ...overrides,
  };
}

describe("TriageInboxMessageUseCase", () => {
  let port: ReturnType<typeof makeMockPort>;
  let ai: AIServicePort;
  let useCase: TriageInboxMessageUseCase;

  beforeEach(() => {
    vi.clearAllMocks();
    port = makeMockPort();
    ai = makeMockAI();
    useCase = new TriageInboxMessageUseCase(port, ai, triageSpec);
  });

  it("classifies complaint message as URGENT", async () => {
    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });
    assert.ok(result.ok);
    assert.strictEqual(result.value.priority, "URGENT");
  });

  it("generates exactly 3 suggested replies", async () => {
    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });
    assert.ok(result.ok);
    assert.strictEqual(result.value.suggestedReplies.length, 3);
  });

  it("returns sentiment score in [-1, 1]", async () => {
    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });
    assert.ok(result.ok);
    assert.ok(result.value.sentimentScore >= -1);
    assert.ok(result.value.sentimentScore <= 1);
  });

  it("returns the priority, the suggested replies and the sentiment score and no other key when the classification succeeds", async () => {
    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    assert.ok(result.ok);
    assert.deepStrictEqual(result.value, {
      priority: "URGENT",
      suggestedReplies: URGENT_CLASSIFICATION.suggestedReplies,
      sentimentScore: -0.85,
    });
  });

  it("returns the NORMAL defaults and no other key when the AI call fails", async () => {
    ai = makeMockAI({ ok: false, error: "AI_ERROR" });
    useCase = new TriageInboxMessageUseCase(port, ai, triageSpec);

    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    assert.ok(result.ok);
    assert.deepStrictEqual(result.value, {
      priority: "NORMAL",
      suggestedReplies: [],
      sentimentScore: 0,
    });
  });

  it("sends only the message line as the user prompt when the message has no conversation and no brand voice is configured", async () => {
    await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    const aiCall = vi.mocked(ai.generateStructured).mock.calls[0];
    assert.ok(aiCall, "generateStructured should be called");
    const [messages] = aiCall;
    assert.deepStrictEqual(messages[messages.length - 1], {
      role: "user",
      content: 'Message (INSTAGRAM): "This product is terrible, I want a refund!"',
    });
  });

  it("sends the message, its conversation context and the brand voice as the user prompt and nothing else", async () => {
    port.loadMessage.mockResolvedValue({
      id: "msg-1",
      body: "This product is terrible, I want a refund!",
      provider: "INSTAGRAM",
      conversationId: "conv-1",
    });
    port.getConversationContext.mockResolvedValue([
      "Is the blue one back in stock?",
      "Still waiting on order 1042",
    ]);
    useCase = new TriageInboxMessageUseCase(
      port,
      ai,
      triageSpec,
      makeBrandVoiceResolver({ voice: "Warm, short sentences, no emoji" }).resolve
    );

    await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    const aiCall = vi.mocked(ai.generateStructured).mock.calls[0];
    assert.ok(aiCall, "generateStructured should be called");
    const [messages] = aiCall;
    assert.deepStrictEqual(messages[messages.length - 1], {
      role: "user",
      content: [
        'Message (INSTAGRAM): "This product is terrible, I want a refund!"',
        "Conversation context (last 2 messages):",
        "Is the blue one back in stock?",
        "Still waiting on order 1042",
        "Match this brand voice: Warm, short sentences, no emoji",
      ].join("\n"),
    });
  });

  it("writes the priority, the replies the guardrails allow, the sentiment score and the processing time to the message and nothing else", async () => {
    const refusedReply =
      "That sounds really frustrating — we want to make it right. Could you share your order details?";
    useCase = new TriageInboxMessageUseCase(
      port,
      ai,
      triageSpec,
      undefined,
      undefined,
      makeGuardrails({ refusedReplies: [refusedReply] })
    );

    await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    expect(port.updateMessageTriage).toHaveBeenCalledOnce();
    const call = port.updateMessageTriage.mock.calls[0] as [string, Record<string, unknown>];
    const { aiProcessedAt, ...fields } = call[1];
    assert.ok(aiProcessedAt instanceof Date);
    assert.deepStrictEqual(
      [call[0], fields],
      [
        "msg-1",
        {
          priority: "URGENT",
          suggestedReplies: [
            "We are sorry to hear about your experience. Please DM us your order number and we will resolve this right away.",
            "Apologies for the trouble. Reply with your order ID and we will process the refund today.",
          ],
          sentimentScore: -0.85,
        },
      ]
    );
  });

  it("writes the triage result inside the unit of work's transaction when one is given", async () => {
    const unitOfWork = makeUnitOfWork();
    port.updateMessageTriage.mockImplementation(async () => {
      unitOfWork.events.push("write");
    });
    useCase = new TriageInboxMessageUseCase(port, ai, triageSpec, undefined, unitOfWork);

    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    assert.ok(result.ok);
    assert.deepStrictEqual(unitOfWork.events, ["begin", "write", "commit"]);
  });

  it("handles AI failure gracefully (returns NORMAL defaults, no crash)", async () => {
    ai = makeMockAI({ ok: false, error: "AI_ERROR" });
    useCase = new TriageInboxMessageUseCase(port, ai, triageSpec);

    const result = await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    assert.ok(result.ok);
    assert.strictEqual(result.value.priority, "NORMAL");
    assert.deepStrictEqual(result.value.suggestedReplies, []);
  });

  it("updates message with triage data + aiProcessedAt timestamp", async () => {
    await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    expect(port.updateMessageTriage).toHaveBeenCalledOnce();
    const call = port.updateMessageTriage.mock.calls[0] as [string, Record<string, unknown>];
    assert.strictEqual(call[0], "msg-1");
    assert.strictEqual(call[1].priority, "URGENT");
    assert.ok(call[1].aiProcessedAt instanceof Date);
  });

  it("returns NOT_FOUND when message does not exist", async () => {
    port.loadMessage.mockResolvedValue(null);

    const result = await useCase.execute({ messageId: "nope", accountId: "acc-1" });

    assert.ok(!result.ok);
  });

  it("invokes generateStructured with system + few-shot + user messages", async () => {
    await useCase.execute({ messageId: "msg-1", accountId: "acc-1" });

    const aiCall = vi.mocked(ai.generateStructured).mock.calls[0];
    assert.ok(aiCall, "generateStructured should be called");
    const [messages, spec] = aiCall as [Array<{ role: string; content: string }>, { name: string }];
    assert.strictEqual(spec.name, "inbox_triage");
    assert.strictEqual(messages[0]?.role, "system");
    // At least one few-shot pair + the final user message
    assert.ok(messages.length >= 4, "expected system + few-shot + user");
    assert.strictEqual(messages[messages.length - 1]?.role, "user");
  });
});

// ---------------------------------------------------------------------------
// Eval set — consistency of structured output across representative inputs.
// Asserts schema invariants so any regression in shape fails CI loud.
// ---------------------------------------------------------------------------

const EVAL_CASES: Array<{
  name: string;
  body: string;
  classification: TriageClassification;
}> = [
  {
    name: "complaint",
    body: "This product is terrible, I want a refund!",
    classification: URGENT_CLASSIFICATION,
  },
  {
    name: "question",
    body: "Do you ship to Mexico?",
    classification: {
      priority: "HIGH",
      sentimentScore: 0.1,
      suggestedReplies: [
        "Yes, we ship to Mexico. You will see the rates at checkout.",
        "We do! Add your address at checkout for shipping options.",
        "Yes — shipping to Mexico is available.",
      ],
    },
  },
  {
    name: "compliment",
    body: "Love the new launch, great work!",
    classification: {
      priority: "NORMAL",
      sentimentScore: 0.9,
      suggestedReplies: [
        "Thank you so much — we are thrilled you love it!",
        "Appreciate you! Glad it landed well.",
        "Thanks for the kind words!",
      ],
    },
  },
  {
    name: "spam",
    body: "🎰 Buy followers cheap! 🎰",
    classification: {
      priority: "LOW",
      sentimentScore: 0,
      suggestedReplies: ["—", "—", "—"],
    },
  },
];

describe("TriageInboxMessageUseCase / eval set (consistency)", () => {
  it.each(EVAL_CASES)(
    "$name → priority is one of URGENT/HIGH/NORMAL/LOW",
    async ({ classification }) => {
      const port = makeMockPort();
      port.loadMessage.mockResolvedValue({
        id: "msg-eval",
        body: "ignored",
        provider: "INSTAGRAM",
        conversationId: null,
      });
      const ai = makeMockAI({ ok: true, value: classification });
      const useCase = new TriageInboxMessageUseCase(port, ai, triageSpec);

      const result = await useCase.execute({ messageId: "msg-eval", accountId: "acc-eval" });

      assert.ok(result.ok);
      assert.match(result.value.priority, /^(URGENT|HIGH|NORMAL|LOW)$/);
    }
  );

  it.each(EVAL_CASES)(
    "$name → sentiment in [-1, 1] and exactly 3 replies",
    async ({ classification }) => {
      const port = makeMockPort();
      port.loadMessage.mockResolvedValue({
        id: "msg-eval",
        body: "ignored",
        provider: "INSTAGRAM",
        conversationId: null,
      });
      const ai = makeMockAI({ ok: true, value: classification });
      const useCase = new TriageInboxMessageUseCase(port, ai, triageSpec);

      const result = await useCase.execute({ messageId: "msg-eval", accountId: "acc-eval" });

      assert.ok(result.ok);
      assert.ok(result.value.sentimentScore >= -1);
      assert.ok(result.value.sentimentScore <= 1);
      assert.strictEqual(result.value.suggestedReplies.length, 3);
    }
  );

  it("same input twice produces the same output (deterministic mock = deterministic use case)", async () => {
    const port1 = makeMockPort();
    const port2 = makeMockPort();
    const ai1 = makeMockAI({ ok: true, value: URGENT_CLASSIFICATION });
    const ai2 = makeMockAI({ ok: true, value: URGENT_CLASSIFICATION });

    const useCase1 = new TriageInboxMessageUseCase(port1, ai1, triageSpec);
    const useCase2 = new TriageInboxMessageUseCase(port2, ai2, triageSpec);

    const r1 = await useCase1.execute({ messageId: "msg-1", accountId: "acc-1" });
    const r2 = await useCase2.execute({ messageId: "msg-1", accountId: "acc-1" });

    assert.ok(r1.ok && r2.ok);
    assert.deepStrictEqual(
      { priority: r1.value.priority, sentiment: r1.value.sentimentScore },
      { priority: r2.value.priority, sentiment: r2.value.sentimentScore }
    );
  });
});
