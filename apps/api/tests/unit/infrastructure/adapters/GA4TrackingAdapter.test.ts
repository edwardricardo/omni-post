/**
 * @file GA4TrackingAdapter.test.ts
 * @description Tests the GA4 adapter against a double of the guarded fetch: what it sends when it is
 *   configured, that it sends nothing when either value of its configuration is missing, and that a
 *   failure of GA4 never reaches the caller nor puts the API secret in a log line.
 * @layer infrastructure
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GA4Event } from "@core/domain/repositories/GA4TrackingPort.js";

const { mockEnv, send } = vi.hoisted(() => ({
  mockEnv: {} as Record<string, string | undefined>,
  send: vi.fn<(url: string, init: RequestInit) => Promise<Response>>(),
}));
vi.mock("../../../../src/config/env.js", () => ({ env: mockEnv }));
vi.mock("@packages/egress", () => ({ guardedFetch: send }));

const { GA4TrackingAdapter } =
  await import("../../../../src/infrastructure/adapters/GA4TrackingAdapter.js");

const makeEvent = (overrides: Partial<GA4Event> = {}): GA4Event => ({
  name: "link_click",
  params: { slug: "spring" },
  clientId: "client-1",
  ...overrides,
});

const makeLogger = () => ({ warn: vi.fn(), error: vi.fn() });

describe("GA4TrackingAdapter", () => {
  beforeEach(() => {
    send.mockReset();
    send.mockResolvedValue(new Response(null, { status: 204 }));
    mockEnv.GA4_MEASUREMENT_ID = "G-TEST";
    mockEnv.GA4_API_SECRET = "a&b";
    mockEnv.GA4_ENDPOINT = undefined;
  });

  it("sends the event to the measurement protocol with both values of its configuration", async () => {
    await new GA4TrackingAdapter().trackEvent(makeEvent());

    const [url, init] = send.mock.calls[0] ?? [];
    expect(url).toBe(
      "https://www.google-analytics.com/mp/collect?measurement_id=G-TEST&api_secret=a%26b"
    );
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      client_id: "client-1",
      events: [{ name: "link_click", params: { slug: "spring" } }],
    });
  });

  it("sends the event to the endpoint of its configuration when it names one", async () => {
    mockEnv.GA4_ENDPOINT = "https://collect.test.invalid/mp";

    await new GA4TrackingAdapter().trackEvent(makeEvent());

    expect(send.mock.calls[0]?.[0]).toBe(
      "https://collect.test.invalid/mp?measurement_id=G-TEST&api_secret=a%26b"
    );
  });

  it.each(["GA4_MEASUREMENT_ID", "GA4_API_SECRET"])(
    "sends nothing when %s is missing",
    async (name) => {
      mockEnv[name] = undefined;

      const result = await new GA4TrackingAdapter().trackEvent(makeEvent());

      expect(result).toEqual({ ok: true, value: undefined });
      expect(send).not.toHaveBeenCalled();
    }
  );

  it("answers ok when GA4 refuses or does not answer, and logs no secret", async () => {
    const logger = makeLogger();
    const adapter = new GA4TrackingAdapter(logger);
    send.mockResolvedValueOnce(new Response(null, { status: 500 }));
    send.mockRejectedValueOnce(new Error("timeout"));

    const answers = [await adapter.trackEvent(makeEvent()), await adapter.trackEvent(makeEvent())];

    expect(answers.map(({ ok }) => ok)).toEqual([true, true]);
    expect([...logger.warn.mock.calls, ...logger.error.mock.calls]).toEqual([
      ['GA4 tracking failed with status 500 for event "link_click"'],
      ['GA4 tracking error for event "link_click": timeout'],
    ]);
  });
});
