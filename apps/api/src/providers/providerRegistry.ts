/**
 * @file providerRegistry.ts
 * @description API-side provider registry: the metadata of every Platform of the centralized
 *              catalog, and the runtime adapter of each Platform the product publishes to.
 * @layer infrastructure
 */
import type { ProviderAdapter } from "@ports/core";
import { createXAdapter } from "@providers/x";
import { createInstagramAdapter } from "@providers/instagram";
import { createFacebookAdapter } from "@providers/facebook";
import { createYouTubeAdapter } from "@providers/youtube";
import { createSnapchatAdapter } from "@providers/snapchat";
import { createTelegramAdapter } from "@providers/telegram";
import { createPinterestAdapter } from "@providers/pinterest";
import { createLinkedInAdapter } from "@providers/linkedin";
import { createBlueskyAdapter } from "@providers/bluesky";
import { createThreadsAdapter } from "@providers/threads";
import { providerLogger } from "../lib/logger.js";
import {
  PROVIDER_CONFIGS,
  getProviderConfig,
  validateContentForProvider,
  type ProviderMetadata,
  type ProviderCapabilities,
  type ProviderLimits,
} from "@shared/types";

/**
 * API-side Provider Registry Service
 *
 * This service manages provider metadata and adapters for the API backend.
 * It uses the centralized provider configuration from @shared/types and extends
 * it with runtime adapter instances for each provider. Supports class-based
 * provider adapters.
 */
class ProviderRegistryService {
  private adapters: Map<string, ProviderAdapter> = new Map();

  constructor() {
    this.registerBuiltInAdapters();
  }

  /**
   * Register built-in provider adapters.
   * The metadata is already centralized in @shared/types/providerConfig,
   * so we only need to register the adapter implementations here.
   *
   * Now uses class-based adapters (singleton instances)
   */
  private registerBuiltInAdapters() {
    this.adapters.set("x", createXAdapter());
    this.adapters.set("instagram", createInstagramAdapter());
    this.adapters.set("facebook", createFacebookAdapter());
    this.adapters.set("youtube", createYouTubeAdapter());
    this.adapters.set("snapchat", createSnapchatAdapter());
    this.adapters.set("telegram", createTelegramAdapter());
    this.adapters.set("pinterest", createPinterestAdapter());
    this.adapters.set("linkedin", createLinkedInAdapter());
    this.adapters.set("bluesky", createBlueskyAdapter());
    this.adapters.set("threads", createThreadsAdapter());
  }

  /**
   * @method registerProvider
   * @description Registers the adapter of a custom provider under its metadata's id. The metadata
   *   itself is not stored: a built-in provider's lives in PROVIDER_CONFIGS, so this method is for
   *   custom or plugin providers, and it logs a warning that points to `registerAdapter`.
   * @param metadata - The provider's metadata, whose id keys the adapter
   * @param adapter - The adapter to register; nothing is registered without one
   */
  registerProvider(metadata: ProviderMetadata, adapter?: ProviderAdapter) {
    // Custom providers would need to be added to PROVIDER_CONFIGS externally
    // or we need a separate custom providers map
    providerLogger.warn(
      "registerProvider is deprecated for built-in providers. Use registerAdapter instead."
    );
    if (adapter) {
      this.adapters.set(metadata.id, adapter);
    }
  }

  /**
   * @method registerAdapter
   * @description Registers, or replaces, the adapter of a provider PROVIDER_CONFIGS holds. This is
   *   the preferred method for adding adapter implementations.
   * @param providerId - The id of a provider of PROVIDER_CONFIGS
   * @param adapter - The adapter to register under that id
   * @throws Error when PROVIDER_CONFIGS holds no provider with that id
   */
  registerAdapter(providerId: string, adapter: ProviderAdapter) {
    const metadata = getProviderConfig(providerId);
    if (!metadata) {
      throw new Error(
        `Cannot register adapter for unknown provider: ${providerId}. ` +
          `Provider must exist in PROVIDER_CONFIGS first.`
      );
    }
    this.adapters.set(providerId, adapter);
  }

  /**
   * @method getProvider
   * @description Reads a provider's metadata from the centralized configuration, whatever its
   *   status.
   * @param id - The provider id
   * @returns The provider's metadata, or undefined when the catalog holds no such id
   */
  getProvider(id: string): ProviderMetadata | undefined {
    return getProviderConfig(id);
  }

  /**
   * @method getAdapter
   * @description Reads the adapter registered for a provider.
   * @param id - The provider id
   * @returns The adapter, or undefined when none is registered for that id
   */
  getAdapter(id: string): ProviderAdapter | undefined {
    return this.adapters.get(id);
  }

  /**
   * @method getAllProviders
   * @description Every provider of the centralized configuration, whatever its status.
   * @returns The metadata of each provider of the catalog
   */
  getAllProviders(): ProviderMetadata[] {
    return Object.values(PROVIDER_CONFIGS);
  }

  /**
   * @method getActiveProviders
   * @description The providers whose status is "active", the ones the product offers.
   * @returns The metadata of each active provider
   */
  getActiveProviders(): ProviderMetadata[] {
    return this.getAllProviders().filter((p) => p.status === "active");
  }

  /**
   * @method getProvidersByCapability
   * @description The active Platforms that have a capability enabled. A Platform the catalog holds
   *   with another status is offered for nothing, so it is never listed as able to publish, read
   *   analytics or anything else.
   * @param capability - The capability the Platforms must have
   * @returns The metadata of each active Platform with that capability
   */
  getProvidersByCapability(capability: keyof ProviderCapabilities): ProviderMetadata[] {
    return this.getActiveProviders().filter((p) => p.capabilities[capability]);
  }

  /**
   * @method getProvidersWithAdapters
   * @description The providers of the catalog that have an adapter registered.
   * @returns The metadata of each provider with an adapter
   */
  getProvidersWithAdapters(): ProviderMetadata[] {
    return this.getAllProviders().filter((p) => this.adapters.has(p.id));
  }

  /**
   * @method getMentionSearchProviders
   * @description Provider ids whose adapter implements market-wide brand-mention
   *   search (`searchMentions`). Provider-agnostic: derived from the registered
   *   adapters, so a new `searchMentions` implementation is included
   *   automatically with no wiring change.
   * @returns Lowercase provider ids that support mention search.
   */
  getMentionSearchProviders(): string[] {
    return this.getProvidersWithAdapters()
      .map((p) => p.id)
      .filter((id) => typeof this.adapters.get(id)?.searchMentions === "function");
  }

  /**
   * @method hasAdapter
   * @description Says whether an adapter is registered for a provider.
   * @param id - The provider id
   * @returns True when an adapter is registered for that id
   */
  hasAdapter(id: string): boolean {
    return this.adapters.has(id);
  }

  /**
   * @method checkProviderHealth
   * @description Checks that a provider's adapter responds, by validating empty credentials: a
   *   refusal or a raised error both count as a response.
   * @param id - The provider id
   * @returns The health and the latency of the call, or unhealthy with an error when no adapter is
   *   registered for that id
   */
  async checkProviderHealth(id: string): Promise<{
    healthy: boolean;
    latency?: number;
    error?: string;
  }> {
    const adapter = this.adapters.get(id);
    if (!adapter) {
      return { healthy: false, error: "Provider not found or adapter not implemented" };
    }

    const startTime = Date.now();
    try {
      // Try to validate with dummy credentials to check if the adapter is responsive
      const _result = await adapter.validateCredentials({});
      const latency = Date.now() - startTime;

      // We expect this to fail with AUTH_INVALID for dummy creds
      // But if it doesn't throw, the adapter is healthy
      return { healthy: true, latency };
    } catch {
      const latency = Date.now() - startTime;
      return {
        healthy: true, // Adapter is healthy if it responds, even with auth error
        latency,
      };
    }
  }

  /**
   * @method checkAllProvidersHealth
   * @description Checks the health of every registered adapter, one after another.
   * @returns A map of provider id to the health `checkProviderHealth` answers for it
   */
  async checkAllProvidersHealth(): Promise<
    Map<
      string,
      {
        healthy: boolean;
        latency?: number;
        error?: string;
      }
    >
  > {
    const results = new Map();

    // Only check health for providers with registered adapters
    const adapterIds = Array.from(this.adapters.keys());
    for (const id of adapterIds) {
      const health = await this.checkProviderHealth(id);
      results.set(id, health);
    }

    return results;
  }

  /**
   * @method validateContent
   * @description Validates content against a provider's limits through the centralized
   *   validation of @shared/types.
   * @param providerId - The provider id
   * @param content - The text to validate
   * @param mediaCount - The number of media attached, none by default
   * @returns Whether the content is valid, with its errors and warnings
   */
  validateContent(
    providerId: string,
    content: string,
    mediaCount: number = 0
  ): { valid: boolean; errors: string[]; warnings: string[] } {
    const result = validateContentForProvider(providerId, content, mediaCount);
    return result;
  }

  /**
   * @method getCharLimit
   * @description Reads a provider's character limit.
   * @param providerId - The provider id
   * @returns The provider's limit, or 280 when the catalog holds no such provider
   */
  getCharLimit(providerId: string): number {
    const provider = this.getProvider(providerId);
    return provider?.limits.maxChars || 280;
  }

  /**
   * @method getMediaLimits
   * @description Reads a provider's limits.
   * @param providerId - The provider id
   * @returns The provider's limits, or undefined when the catalog holds no such provider
   */
  getMediaLimits(providerId: string): ProviderLimits | undefined {
    const provider = this.getProvider(providerId);
    return provider?.limits;
  }

  /**
   * @method supportsCapability
   * @description Says whether a provider's metadata enables a capability, whatever its status.
   * @param providerId - The provider id
   * @param capability - The capability
   * @returns True when the catalog holds the provider with that capability enabled
   */
  supportsCapability(providerId: string, capability: keyof ProviderCapabilities): boolean {
    const provider = this.getProvider(providerId);
    return provider?.capabilities[capability] || false;
  }

  /**
   * @method needsThreading
   * @description Says whether content must be split into a thread on a provider: it is longer
   *   than the provider's character limit and the provider supports threading.
   * @param providerId - The provider id
   * @param content - The text to publish
   * @returns True when the content must be threaded
   */
  needsThreading(providerId: string, content: string): boolean {
    const provider = this.getProvider(providerId);
    if (!provider) return false;

    return content.length > provider.limits.maxChars && provider.capabilities.threading === true;
  }

  /**
   * @method calculateThreadSize
   * @description Counts the posts a thread of the content takes on a provider.
   * @param providerId - The provider id
   * @param content - The text to publish
   * @returns 1 when the content needs no thread, otherwise its length over the character limit,
   *   rounded up
   */
  calculateThreadSize(providerId: string, content: string): number {
    if (!this.needsThreading(providerId, content)) {
      return 1;
    }

    const charLimit = this.getCharLimit(providerId);
    return Math.ceil(content.length / charLimit);
  }
}

// Export class for testing
export { ProviderRegistryService };

// Export singleton instance
export const providerRegistry = new ProviderRegistryService();

// Re-export types from centralized config for backward compatibility
export type { ProviderMetadata, ProviderCapabilities, ProviderLimits };
