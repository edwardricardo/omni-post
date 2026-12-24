/**
 * @file mutations.ts
 * @description Mutation hooks for SSO: configure, enable and disable OIDC.
 * @layer infrastructure
 */

"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { configureOidc, disableSso, enableOidc } from "./api";

/**
 * @hook useConfigureOidc
 * @description Mutation hook for saving OIDC SSO configuration.
 * @returns TanStack Query mutation that invalidates the OIDC config on success
 */
export function useConfigureOidc() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: configureOidc,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sso", "oidc"] });
    },
  });
}

/**
 * @hook useEnableOidc
 * @description Mutation hook for enabling OIDC SSO for the account.
 * @returns TanStack Query mutation that invalidates all SSO queries on success
 */
export function useEnableOidc() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: enableOidc,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sso"] });
    },
  });
}

/**
 * @hook useDisableSso
 * @description Mutation hook for disabling OIDC SSO for the account.
 * @returns TanStack Query mutation that invalidates all SSO queries on success
 */
export function useDisableSso() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: disableSso,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["sso"] });
    },
  });
}
