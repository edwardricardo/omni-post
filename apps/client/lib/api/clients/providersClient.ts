/**
 * @file providersClient.ts
 * @description Providers domain client. Lists the configured providers.
 * @layer infrastructure
 */

import type { Provider } from "../types";
import { request } from "./request";

export interface ProvidersListResponse {
  ok: boolean;
  providers: Provider[];
  total: number;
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
}
