"use client";

/**
 * @file useProviders.ts
 * @description Canonical provider hook for the client app. Wraps the typed
 *              `apiClient.getProviders()` call (proxied through Next.js so
 *              auth cookies are forwarded correctly) and augments the raw
 *              backend response with the local provider registry: its static
 *              provider configs and a config lookup by provider id.
 *
 *              This is the single canonical `useProviders` import path for
 *              components that need the registry configs; `useApiProviders`
 *              in `lib/api/hooks.ts` remains available for callers that only
 *              need raw TanStack data without them.
 * @layer infrastructure
 */

import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import type { Provider } from "@/lib/api/types";
import { providerRegistry, type ProviderConfig } from "@/lib/providers/registry";

/**
 * @interface UseProvidersResult
 * @description Public shape returned by `useProviders()`. Combines the live
 *              backend provider list with locally-known config from
 *              `providerRegistry`.
 */
interface UseProvidersResult {
  /** Backend providers as returned by `GET /providers`. */
  providers: Provider[];
  /** Static provider configs known by the local registry. */
  providerConfigs: ProviderConfig[];
  isLoading: boolean;
  error: Error | null;
  /** Subset of `providers` whose `isActive` flag is true. */
  enabledProviders: Provider[];
  /** Look up a registry config by provider id. */
  getProviderConfig: (providerId: string) => ProviderConfig | undefined;
}

/**
 * @hook useProviders
 * @description Fetches providers from the backend (through the proxy) and
 *              augments them with the local registry configs.
 * @returns The backend providers, the enabled ones, the registry configs, the query state and
 *   the config lookup (`UseProvidersResult`)
 */
export function useProviders(): UseProvidersResult {
  const { data, isLoading, error } = useQuery({
    queryKey: ["providers"],
    queryFn: () => apiClient.getProviders(),
  });

  const providers: Provider[] = data?.providers ?? [];
  const providerConfigs = providerRegistry.getAllProviders();
  const enabledProviders = providers.filter((provider) => provider.isActive);

  const getProviderConfig = (providerId: string): ProviderConfig | undefined => {
    return providerRegistry.getProvider(providerId);
  };

  return {
    providers,
    providerConfigs,
    isLoading,
    error: error as Error | null,
    enabledProviders,
    getProviderConfig,
  };
}
