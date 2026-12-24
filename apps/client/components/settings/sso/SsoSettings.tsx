/**
 * @file SsoSettings.tsx
 * @component SsoSettings
 * @description Main SSO settings component: the current status and the OpenID Connect form.
 * @layer infrastructure
 */

"use client";

import { useOidcConfig } from "@/hooks/api/useSso";
import { SsoStatusBanner } from "./SsoStatusBanner";
import { OidcConfigForm } from "./OidcConfigForm";

interface SsoSettingsProps {
  accountId: string;
}

/** Shows whether single sign-on is active and the form that configures OpenID Connect. */
export function SsoSettings({ accountId }: SsoSettingsProps) {
  const { data: oidcConfig } = useOidcConfig();
  const isActive = oidcConfig?.isActive === true;

  return (
    <div className="space-y-6">
      <SsoStatusBanner provider={isActive ? "OIDC" : "NONE"} isActive={isActive} />
      <OidcConfigForm accountId={accountId} />
    </div>
  );
}
