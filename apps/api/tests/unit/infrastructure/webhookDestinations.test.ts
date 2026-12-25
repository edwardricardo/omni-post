/**
 * @file webhookDestinations.test.ts
 * @description Where a webhook may go, through the senders that share the outgoing client: the
 *   Slack and Teams notifications and the deliveries to an integration's subscribers. An address
 *   that is not of the public internet receives nothing and the delivery fails as any other; a
 *   receiver that answers with a redirection is not followed. The guard is the real one.
 * @layer infrastructure
 */
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationPayload } from "@core/domain/repositories/ExternalNotifierPort.js";
import type { IntegrationSubscriptionRepository } from "@core/domain/repositories/IntegrationSubscriptionRepository.js";
import { TriggerIntegrationEventService } from "@core/integrations/TriggerIntegrationEventService.js";
import { FetchHttpClient } from "../../../src/infrastructure/adapters/FetchHttpClient.js";
import { SlackNotifierAdapter } from "../../../src/infrastructure/adapters/SlackNotifierAdapter.js";
import { TeamsNotifierAdapter } from "../../../src/infrastructure/adapters/TeamsNotifierAdapter.js";
import { openInternalListener, type InternalListener } from "../helpers/internalListener.js";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("../../../src/lib/logger.js", () => ({ createLogger: () => ({ warn }) }));

function makeNotification(overrides: Partial<NotificationPayload> = {}): NotificationPayload {
  return {
    title: "Published",
    message: "A post was published",
    event: "post.published",
    projectId: "project-1",
    ...overrides,
  };
}

/** Delivers an event to one subscriber at the address. */
async function deliverTo(address: string): Promise<void> {
  const subscriptions = [{ id: "subscription-1", targetUrl: address }];
  const repository = {
    findActiveByEvent: async () => subscriptions,
  } as unknown as IntegrationSubscriptionRepository;
  await new TriggerIntegrationEventService(repository, new FetchHttpClient()).fire(
    "post.published",
    { postId: "post-1" }
  );
}

describe("a webhook to an address that is not of the public internet", () => {
  let internal: InternalListener;

  beforeEach(async () => {
    warn.mockReset();
    internal = await openInternalListener();
  });

  afterEach(() => internal.close());

  it("sends no Slack notification, and the answer names no address", async () => {
    const sent = await new SlackNotifierAdapter(new FetchHttpClient()).send(
      `https://localhost:${internal.port}/hook`,
      makeNotification()
    );

    expect(internal.connections()).toBe(0);
    expect(sent).toMatchObject({
      ok: false,
      error: { message: "Invariant violated: Slack webhook delivery failed: network error" },
    });
  });

  it("sends no Teams notification, and the answer names no address", async () => {
    const sent = await new TeamsNotifierAdapter(new FetchHttpClient()).send(
      `https://localhost:${internal.port}/hook`,
      makeNotification()
    );

    expect(internal.connections()).toBe(0);
    expect(sent).toMatchObject({
      ok: false,
      error: { message: "Invariant violated: Teams webhook delivery failed: network error" },
    });
  });

  it("delivers no event to a subscriber, and the emitter does not fail", async () => {
    await expect(deliverTo(`https://${internal.authority}/hook`)).resolves.toBeUndefined();

    expect(internal.connections()).toBe(0);
  });

  it("logs the failed delivery with its host and code, without its path or what the name resolved to", async () => {
    await deliverTo(`https://localhost:${internal.port}/hook/subscriber-token`);

    expect(warn.mock.calls).toEqual([
      [
        {
          operation: "http.post",
          host: `localhost:${internal.port}`,
          failure: "NETWORK",
          code: "EGRESS_DESTINATION_REFUSED",
        },
        "Outgoing request failed",
      ],
    ]);
  });
});

describe("a webhook whose receiver answers with a redirection", () => {
  const receiver = setupServer();
  const moved = vi.fn();

  beforeEach(() => {
    moved.mockReset();
    warn.mockReset();
    receiver.listen({ onUnhandledFrame: "error" });
    receiver.use(
      http.post("https://hooks.example.test/old", () =>
        HttpResponse.redirect("https://hooks.example.test/new", 307)
      ),
      http.post("https://hooks.example.test/new", () => {
        moved();
        return new HttpResponse(null, { status: 204 });
      })
    );
  });

  afterEach(() => receiver.close());

  it("does not repeat the delivery at the other address, and reports a failure", async () => {
    const posted = await new FetchHttpClient().post("https://hooks.example.test/old", "{}");

    expect(moved).not.toHaveBeenCalled();
    expect(posted).toEqual({ ok: false, error: "NETWORK" });
  });
});
