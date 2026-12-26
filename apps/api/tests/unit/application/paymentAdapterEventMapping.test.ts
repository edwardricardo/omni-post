/**
 * @file paymentAdapterEventMapping.test.ts
 * @description Unit tests for the event mapping of the Stripe and Paddle payment adapters: each
 *   maps its gateway's webhook event types to the billing domain events.
 * @layer infrastructure
 */

import { beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { StripePaymentAdapter } from "../../../src/infrastructure/billing/StripePaymentAdapter.js";
import { PaddlePaymentAdapter } from "../../../src/infrastructure/billing/PaddlePaymentAdapter.js";

describe("StripePaymentAdapter.mapEventType", () => {
  let adapter: StripePaymentAdapter;

  beforeEach(() => {
    adapter = new StripePaymentAdapter({
      secretKey: "sk_test_xxx",
      webhookSecret: "whsec_xxx",
    });
  });

  it("maps Stripe events to domain events", () => {
    assert.strictEqual(
      adapter.mapEventType("customer.subscription.created"),
      "subscription.activated"
    );
    assert.strictEqual(adapter.mapEventType("invoice.payment_succeeded"), "payment.succeeded");
    assert.strictEqual(adapter.mapEventType("invoice.payment_failed"), "payment.failed");
    assert.strictEqual(
      adapter.mapEventType("customer.subscription.deleted"),
      "subscription.canceled"
    );
    assert.strictEqual(
      adapter.mapEventType("customer.subscription.trial_will_end"),
      "trial.ending_soon"
    );
    assert.strictEqual(adapter.mapEventType("unknown.event"), null);
  });
});

describe("PaddlePaymentAdapter.mapEventType", () => {
  let adapter: PaddlePaymentAdapter;

  beforeEach(() => {
    adapter = new PaddlePaymentAdapter({
      apiKey: "test_key",
      webhookSecret: "test_secret",
      sandbox: true,
    });
  });

  it("maps Paddle events to domain events", () => {
    assert.strictEqual(adapter.mapEventType("subscription.activated"), "subscription.activated");
    assert.strictEqual(adapter.mapEventType("transaction.completed"), "payment.succeeded");
    assert.strictEqual(adapter.mapEventType("transaction.payment_failed"), "payment.failed");
    assert.strictEqual(adapter.mapEventType("subscription.canceled"), "subscription.canceled");
    assert.strictEqual(adapter.mapEventType("subscription.trial_ending"), "trial.ending_soon");
    assert.strictEqual(adapter.mapEventType("unknown.event"), null);
  });
});
