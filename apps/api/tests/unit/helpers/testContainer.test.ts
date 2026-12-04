/**
 * @file testContainer.test.ts
 * @description Pins the route-test composition root and the defect it exists to
 *   close. `ContainerSetupOptions.apiMetrics` is REQUIRED, but nothing under
 *   `apps/api/tests` is opened by a compiler, so 22 harnesses omitted it and the
 *   container registered `TOKENS.ApiMetrics` as `undefined`. Resolution used to hand
 *   that `undefined` straight back instead of throwing, so there was no runtime
 *   signal either — until an injected consumer dereferenced it.
 *
 *   `Container.registerInstance` now refuses `undefined`, so the first case below
 *   states the refusal: a container built without a collector fails while it is
 *   composed, naming the token. It goes through `setupContainer` directly because
 *   the seam always supplies a collector, which is why this file stays the one
 *   test that calls it.
 *   The remaining cases pin what the seam guarantees: a live collector on the exact
 *   dereference chain the brute-force adapter uses, a registry that cannot disturb
 *   the process-wide one production scrapes, and an explicit override by identity;
 *   and what it composes for the event dispatcher: the in-memory one when the caller
 *   gives none, the caller's own by identity otherwise.
 * @layer infrastructure
 */

import { describe, it, expect, beforeEach } from "vitest";
import * as client from "prom-client";
import {
  InMemoryEventDispatcher,
  type DomainEvent,
  type EventDispatcher,
} from "@core/domain/index.js";
import { resetContainer } from "../../../src/infrastructure/container/Container.js";
import { setupContainer } from "../../../src/infrastructure/container/setup.js";
import { TOKENS } from "../../../src/infrastructure/container/types.js";
import { ApiMetrics } from "../../../src/metrics/apiMetrics.js";
import { createMockPrismaModule } from "./mockPrisma.js";
import { createRouteTestContainer, createTestApiMetrics } from "./testContainer.js";

/** The exact label set `RedisBruteForceAdapter` passes on the login path. */
const LOGIN_THREAT = { threat_type: "blocked_ip_attempt", endpoint: "login" } as const;

function makeDomainEvent(overrides?: Partial<DomainEvent>): DomainEvent {
  return {
    eventId: "evt-001",
    eventType: "PostCreated",
    aggregateId: "post-001",
    aggregateType: "Post",
    occurredAt: new Date("2026-01-01T00:00:00.000Z"),
    version: 1,
    ...overrides,
  };
}

describe("createRouteTestContainer", () => {
  let prisma: ReturnType<typeof createMockPrismaModule>["prisma"];

  beforeEach(() => {
    resetContainer();
    prisma = createMockPrismaModule().prisma;
  });

  it("refuses to build a container without apiMetrics, naming the token", () => {
    expect(() => {
      // canon-exception: test-fixture
      setupContainer({ prisma } as never);
    }).toThrow(`Cannot register undefined as an instance: ${TOKENS.ApiMetrics.toString()}`);
  });

  it("registers a live collector whose brute-force dereference chain executes", () => {
    const container = createRouteTestContainer({ prisma: prisma as never });

    const resolved = container.resolve<ApiMetrics>(TOKENS.ApiMetrics);

    expect(resolved).toBeInstanceOf(ApiMetrics);
    expect(() => {
      resolved.metrics.securityThreats.inc(LOGIN_THREAT);
    }).not.toThrow();
  });

  it("keeps its collectors off the process-wide registry production scrapes", () => {
    createRouteTestContainer({ prisma: prisma as never });
    resetContainer();
    createRouteTestContainer({ prisma: prisma as never });

    expect(client.register.getSingleMetric("api_http_requests_total")).toBeUndefined();
  });

  it("returns the caller's own collector when one is supplied", () => {
    const mine = createTestApiMetrics();

    const container = createRouteTestContainer({ prisma: prisma as never, apiMetrics: mine });

    expect(container.resolve<ApiMetrics>(TOKENS.ApiMetrics)).toBe(mine);
  });

  it("delivers a dispatched event to its in-process handler when the caller gives no dispatcher", async () => {
    const container = createRouteTestContainer({ prisma: prisma as never });
    const dispatcher = container.resolve<EventDispatcher>(TOKENS.EventDispatcher);
    const event = makeDomainEvent();
    const received: DomainEvent[] = [];
    dispatcher.register(event.eventType, {
      async handle(delivered: DomainEvent) {
        received.push(delivered);
      },
    });

    await dispatcher.dispatch(event);

    expect(received).toEqual([event]);
    expect(dispatcher).toBeInstanceOf(InMemoryEventDispatcher);
  });

  it("returns the caller's own event dispatcher when one is supplied", () => {
    const mine = new InMemoryEventDispatcher();

    const container = createRouteTestContainer({ prisma: prisma as never, eventDispatcher: mine });

    expect(container.resolve<EventDispatcher>(TOKENS.EventDispatcher)).toBe(mine);
  });
});
