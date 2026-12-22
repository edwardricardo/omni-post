/**
 * @file providerService.ts
 * @description Provider catalog service: every provider of the centralized catalog, with
 *              consistent error handling and logging.
 * @layer infrastructure
 */

import { BaseService } from "../services/BaseService.js";
import { providerRegistry } from "./providerRegistry.js";

/**
 * Provider Service
 * Reads the provider catalog of the registry.
 */
export class ProviderService extends BaseService {
  constructor() {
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
}
