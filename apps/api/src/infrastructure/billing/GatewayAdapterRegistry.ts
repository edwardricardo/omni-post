/**
 * @file GatewayAdapterRegistry.ts
 * @description Registry that holds both Stripe and Paddle payment adapters.
 *   Enables dual-gateway operations required for gateway switching.
 *   Adapters are lazily instantiated on first access and cached.
 * @layer infrastructure
 */

import type { PaymentAdapter, GatewayProviderType, GatewayAdapterRegistryPort } from "@ports/core";
import { env } from "../../config/env.js";
import { StripePaymentAdapter, type StripeConfig } from "./StripePaymentAdapter.js";
import { PaddlePaymentAdapter, type PaddleConfig } from "./PaddlePaymentAdapter.js";

/** A gateway that is not configured is absent, never a config of empty strings. */
interface GatewayRegistryConfig {
  stripe?: StripeConfig;
  paddle?: PaddleConfig;
}

export class GatewayAdapterRegistry implements GatewayAdapterRegistryPort {
  private stripeAdapter: StripePaymentAdapter | null = null;
  private paddleAdapter: PaddlePaymentAdapter | null = null;
  private readonly config: GatewayRegistryConfig;

  constructor(config: GatewayRegistryConfig) {
    this.config = config;
  }

  /**
   * @method getAdapter
   * @description Returns the adapter of a gateway, built on first use and kept. Throws when that
   *   gateway is not configured.
   * @param provider - The gateway whose adapter is asked for
   * @returns The gateway's payment adapter
   */
  getAdapter(provider: GatewayProviderType): PaymentAdapter {
    if (provider === "stripe") {
      if (!this.stripeAdapter) {
        if (!this.config.stripe) {
          throw new Error(
            "Stripe adapter requested but Stripe is not configured: set STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET"
          );
        }
        this.stripeAdapter = new StripePaymentAdapter(this.config.stripe);
      }
      return this.stripeAdapter;
    }

    if (!this.paddleAdapter) {
      if (!this.config.paddle) {
        throw new Error(
          "Paddle adapter requested but Paddle is not configured: set PADDLE_API_KEY and PADDLE_WEBHOOK_SECRET"
        );
      }
      this.paddleAdapter = new PaddlePaymentAdapter(this.config.paddle);
    }
    return this.paddleAdapter;
  }
}

/**
 * @function createGatewayRegistry
 * @description Factory that creates a registry with configs from environment variables.
 *              Each provider's secretKey/apiKey + webhookSecret pair must be set
 *              together — partial config throws at startup (not at first use).
 * @returns The registry, holding only the gateways that are configured
 */
export function createGatewayRegistry(): GatewayAdapterRegistry {
  const stripeConfigured = Boolean(env.STRIPE_SECRET_KEY) || Boolean(env.STRIPE_WEBHOOK_SECRET);
  if (stripeConfigured && (!env.STRIPE_SECRET_KEY || !env.STRIPE_WEBHOOK_SECRET)) {
    throw new Error(
      "Stripe is partially configured. Set BOTH STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET, or neither."
    );
  }

  const paddleConfigured = Boolean(env.PADDLE_API_KEY) || Boolean(env.PADDLE_WEBHOOK_SECRET);
  if (paddleConfigured && (!env.PADDLE_API_KEY || !env.PADDLE_WEBHOOK_SECRET)) {
    throw new Error(
      "Paddle is partially configured. Set BOTH PADDLE_API_KEY and PADDLE_WEBHOOK_SECRET, or neither."
    );
  }

  // A gateway is present only when both its key and its webhook secret are set; spreading a falsy
  // `&&` result adds no property, so an unconfigured gateway is simply absent.
  return new GatewayAdapterRegistry({
    ...(env.STRIPE_SECRET_KEY &&
      env.STRIPE_WEBHOOK_SECRET && {
        stripe: {
          secretKey: env.STRIPE_SECRET_KEY,
          webhookSecret: env.STRIPE_WEBHOOK_SECRET,
        },
      }),
    ...(env.PADDLE_API_KEY &&
      env.PADDLE_WEBHOOK_SECRET && {
        paddle: {
          apiKey: env.PADDLE_API_KEY,
          webhookSecret: env.PADDLE_WEBHOOK_SECRET,
          sandbox: env.PADDLE_SANDBOX ?? false,
        },
      }),
  });
}
