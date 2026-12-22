/**
 * @file providerService.ts
 * @description Provider catalog service: the providers of the centralized catalog, the active
 *              ones, the ones with a capability and one by id, with consistent error handling
 *              and logging.
 * @layer infrastructure
 */

import type { PrismaClient } from "@infra/prisma";
import { BaseService } from "../services/BaseService.js";
import { providerRegistry } from "./providerRegistry.js";
import type { ProviderCapabilities } from "@shared/types";

export type ProviderCapability =
  | "publish"
  | "schedule"
  | "analytics"
  | "comments"
  | "replies"
  | "threading"
  | "stories"
  | "reels"
  | "carousel";

/**
 * Provider Service
 * Handles provider metadata, capabilities, and registry operations
 */
export class ProviderService extends BaseService {
  constructor(private readonly prisma: PrismaClient) {
    super("ProviderService");
  }

  /**
   * @method getAllProviders
   * @description Reads every provider of the catalog, whatever its status, and logs the
   *   operation through the base service.
   * @returns The providers and their count; the promise rejects with the original error when
   *   the registry read throws.
   */
  async getAllProviders() {
    return this.execute({ operation: "getAllProviders" }, async () => {
      const providers = providerRegistry.getAllProviders();
      return {
        providers,
        total: providers.length,
      };
    });
  }

  /**
   * @method getActiveProviders
   * @description Reads the providers of the catalog whose status is "active", and logs the
   *   operation through the base service.
   * @returns The active providers and their count; the promise rejects with the original
   *   error when the registry read throws.
   */
  async getActiveProviders() {
    return this.execute({ operation: "getActiveProviders" }, async () => {
      const providers = providerRegistry.getActiveProviders();
      return {
        providers,
        total: providers.length,
      };
    });
  }

  /**
   * @method getProvidersByCapability
   * @description Reads the active providers that have a capability enabled, and logs the
   *   operation with the capability as metadata.
   * @param capability - The capability the providers must have
   * @returns The capability, the matching providers and their count; the promise rejects with
   *   the original error when the registry read throws.
   */
  async getProvidersByCapability(capability: ProviderCapability) {
    return this.execute(
      { operation: "getProvidersByCapability", metadata: { capability } },
      async () => {
        const providers = providerRegistry.getProvidersByCapability(
          capability as keyof ProviderCapabilities
        );
        return {
          capability,
          providers,
          total: providers.length,
        };
      }
    );
  }

  /**
   * @method getProviderById
   * @description Reads one provider of the catalog by id, and logs the operation with the id
   *   as metadata.
   * @param providerId - The provider id
   * @returns The provider metadata, or `null` when the catalog holds no provider with that
   *   id; the promise rejects with the original error when the registry read throws.
   */
  async getProviderById(providerId: string) {
    return this.execute({ operation: "getProviderById", metadata: { providerId } }, async () => {
      const provider = providerRegistry.getProvider(providerId);
      return provider ?? null;
    });
  }
}
