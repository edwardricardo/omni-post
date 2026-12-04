/**
 * @file providersClient.ts
 * @description Providers domain client. Lists providers, fetches provider
 *              metadata, and reads one provider's health status.
 * @layer infrastructure
 */

import type { Provider, ProviderHealth } from "../types";
import { request } from "./request";

export interface ProvidersListResponse {
  ok: boolean;
  providers: Provider[];
  total: number;
}

export interface ProviderEnvelope {
  ok: boolean;
  provider: Provider;
}

export interface ProviderHealthEnvelope {
  ok: boolean;
  health: ProviderHealth;
}

/**
 * @class ProvidersClient
 * @description Client for `/providers` endpoints.
 */
export class ProvidersClient {
  constructor(private readonly baseUrl: string) {}

  /**
   * @method getProviders
   * @description Lists all configured providers.
   * @returns The providers and their count; rejects with an `ApiError` on a non-2xx answer
   */
  async getProviders(): Promise<ProvidersListResponse> {
    return request<ProvidersListResponse>(this.baseUrl, "/providers");
  }

  /**
   * @method getActiveProviders
   * @description Lists only providers currently active for the user.
   * @returns The active providers and their count; rejects with an `ApiError` on a non-2xx
   *   answer
   */
  async getActiveProviders(): Promise<ProvidersListResponse> {
    return request<ProvidersListResponse>(this.baseUrl, "/providers/active");
  }

  /**
   * @method getProviderById
   * @description Fetches a provider by ID.
   * @param id - Provider identifier
   * @returns The provider; rejects with an `ApiError` on a non-2xx answer, 404 included
   */
  async getProviderById(id: string): Promise<ProviderEnvelope> {
    return request<ProviderEnvelope>(this.baseUrl, `/providers/${id}`);
  }

  /**
   * @method getProviderHealth
   * @description Reads health status for a single provider.
   * @param id - Provider identifier
   * @returns The provider's health; rejects with an `ApiError` on a non-2xx answer
   */
  async getProviderHealth(id: string): Promise<ProviderHealthEnvelope> {
    return request<ProviderHealthEnvelope>(this.baseUrl, `/providers/${id}/health`);
  }
}
