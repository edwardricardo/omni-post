/**
 * @file sentryAiPayload.integration.test.ts
 * @description What a call to an AI provider leaves in Sentry: the span of the call, with its model,
 *   and neither the prompt nor the answer. Sentry instruments the providers' own libraries when they
 *   load after it, and collects both texts unless it is told not to, so the suite runs that order:
 *   the real `initSentry` first, then the OpenAI library, against a local server that answers.
 *   The transport records instead of sending.
 *
 *   The suite fails on an empty run too: the span of the call must arrive, because the absence of a
 *   text proves nothing when the call was not seen.
 * @layer infrastructure
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { env } from "../../src/config/env.js";
import { initSentry, Sentry } from "../../src/observability/sentryInit.js";

const DSN = "https://public@sentry-ai-payload.invalid/1";
const MODEL = "model-of-the-gate";
const PROMPT = "PROMPT-OF-A-MEMBER";
const ANSWER = "ANSWER-FOR-A-MEMBER";

describe("what a call to an AI provider leaves in Sentry", () => {
  const sent: string[] = [];
  let server: Server;

  before(async () => {
    assert.equal(
      env.TRACING_ENABLED,
      false,
      "the gate reads Sentry's own traces: run it with tracing off"
    );
    initSentry(DSN, "integration", 1);
    const transport = Sentry.getClient()?.getTransport();
    assert.ok(transport, "initSentry did not create a Sentry client with a transport");
    transport.send = async (envelope) => {
      sent.push(JSON.stringify(envelope));
      return {};
    };
    server = createServer((_request, response) => {
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          id: "completion-1",
          object: "chat.completion",
          created: 0,
          model: MODEL,
          choices: [
            { index: 0, finish_reason: "stop", message: { role: "assistant", content: ANSWER } },
          ],
        })
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;

    // Loaded only now, so the library loads after Sentry's instrumentation is in place.
    const { default: OpenAI } = await import("openai");
    const client = new OpenAI({ apiKey: "gate", baseURL: `http://127.0.0.1:${port}/v1` });
    const completion = await Sentry.startSpan({ name: "generate", op: "task" }, () =>
      client.chat.completions.create({
        model: MODEL,
        messages: [{ role: "user", content: PROMPT }],
      })
    );
    assert.equal(completion.choices[0]?.message.content, ANSWER);
    assert.ok(await Sentry.flush(5_000), "Sentry did not flush within 5 s");
  });

  after(async () => {
    server.close();
    await Sentry.close(2_000);
  });

  it("sends the span of the call, with its model", () => {
    const withModel = sent.filter(
      (envelope) => envelope.includes("gen_ai.request.model") && envelope.includes(MODEL)
    );

    assert.ok(withModel.length > 0, `the call was not seen: ${sent.join("\n").slice(0, 2_000)}`);
  });

  for (const [what, text] of [
    ["prompt", PROMPT],
    ["answer", ANSWER],
  ] as const) {
    it(`sends nothing of the ${what}`, () => {
      assert.equal(sent.filter((envelope) => envelope.includes(text)).length, 0);
    });
  }
});
