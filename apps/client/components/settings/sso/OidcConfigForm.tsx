/**
 * @file OidcConfigForm.tsx
 * @component OidcConfigForm
 * @description OpenID Connect configuration form with redirect URI display.
 * @layer infrastructure
 */

"use client";

import { useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { Button, Input, Label } from "@packages/ui";
import { Copy, Check } from "lucide-react";
import { useOidcConfig, useConfigureOidc, useEnableOidc } from "@/hooks/api/useSso";

interface OidcConfigFormProps {
  accountId: string;
}

/** The form that stores an account's OpenID Connect provider and shows the redirect URI to register there. */
export function OidcConfigForm({ accountId }: OidcConfigFormProps) {
  const t = useTranslations("settings.components");
  const { data: config } = useOidcConfig();
  const configureMutation = useConfigureOidc();
  const enableMutation = useEnableOidc();

  const [issuerUrl, setIssuerUrl] = useState(config?.issuerUrl ?? "");
  const [clientId, setClientId] = useState(config?.clientId ?? "");
  const [clientSecret, setClientSecret] = useState("");
  const [scopes, setScopes] = useState(config?.scopes?.join(", ") ?? "openid, email, profile");
  const [emailAttr, setEmailAttr] = useState(config?.attributeMapping?.email ?? "email");
  const [nameAttr, setNameAttr] = useState(config?.attributeMapping?.firstName ?? "name");
  const [saved, setSaved] = useState(false);
  const [copiedRedirect, setCopiedRedirect] = useState(false);

  const redirectUri = `${typeof window !== "undefined" ? window.location.origin : ""}/customer/auth/oidc/${accountId}/callback`;

  const canSave =
    issuerUrl.startsWith("https://") &&
    clientId.trim().length > 0 &&
    clientSecret.trim().length > 0 &&
    emailAttr.trim().length > 0;

  const handleSave = useCallback(async () => {
    if (!canSave) return;
    const scopeArray = scopes
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    await configureMutation.mutateAsync({
      issuerUrl: issuerUrl.trim(),
      clientId: clientId.trim(),
      clientSecret: clientSecret.trim(),
      ...(scopeArray.length > 0 ? { scopes: scopeArray } : {}),
      attributeMapping: {
        email: emailAttr.trim(),
        ...(nameAttr.trim() ? { firstName: nameAttr.trim() } : {}),
      },
    });
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  }, [canSave, issuerUrl, clientId, clientSecret, scopes, emailAttr, nameAttr, configureMutation]);

  const handleEnable = useCallback(async () => {
    await enableMutation.mutateAsync();
  }, [enableMutation]);

  const copyRedirect = useCallback(() => {
    navigator.clipboard.writeText(redirectUri);
    setCopiedRedirect(true);
    setTimeout(() => setCopiedRedirect(false), 2000);
  }, [redirectUri]);

  return (
    <div className="space-y-6">
      {/* Redirect URI (read-only) */}
      <div className="rounded-lg border p-4 bg-muted/30">
        <h3 className="text-sm font-medium mb-2">{t("oidc.redirectUri")}</h3>
        <p className="text-xs text-muted-foreground mb-2">{t("oidc.redirectUriHint")}</p>
        <div className="flex items-center gap-2">
          <code className="flex-1 text-sm bg-background rounded px-2 py-1 border font-mono truncate">
            {redirectUri}
          </code>
          <Button variant="ghost" size="sm" onClick={copyRedirect}>
            {copiedRedirect ? (
              <Check aria-hidden="true" className="h-4 w-4 text-green-600" />
            ) : (
              <Copy aria-hidden="true" className="h-4 w-4" />
            )}
          </Button>
        </div>
      </div>

      {/* Provider Configuration */}
      <div className="space-y-4">
        <h3 className="text-sm font-medium">{t("oidc.providerConfig")}</h3>

        <div>
          <Label htmlFor="oidc-issuer">{t("oidc.issuerUrl")}</Label>
          {(() => {
            const issuerInvalid = !!issuerUrl && !issuerUrl.startsWith("https://");
            return (
              <>
                <Input
                  id="oidc-issuer"
                  type="url"
                  value={issuerUrl}
                  onChange={(e) => setIssuerUrl(e.target.value)}
                  placeholder="https://accounts.google.com"
                  aria-invalid={issuerInvalid ? "true" : undefined}
                  aria-describedby={issuerInvalid ? "oidc-issuer-error" : undefined}
                />
                {issuerInvalid && (
                  <p id="oidc-issuer-error" role="alert" className="text-xs text-red-600 mt-1">
                    {t("oidc.mustUseHttps")}
                  </p>
                )}
              </>
            );
          })()}
        </div>

        <div>
          <Label htmlFor="oidc-client-id">{t("oidc.clientId")}</Label>
          <Input
            id="oidc-client-id"
            value={clientId}
            onChange={(e) => setClientId(e.target.value)}
            placeholder="your-client-id"
          />
        </div>

        <div>
          <Label htmlFor="oidc-client-secret">{t("oidc.clientSecret")}</Label>
          <Input
            id="oidc-client-secret"
            type="password"
            value={clientSecret}
            onChange={(e) => setClientSecret(e.target.value)}
            placeholder="your-client-secret"
          />
        </div>

        <div>
          <Label htmlFor="oidc-scopes">{t("oidc.scopes")}</Label>
          <Input
            id="oidc-scopes"
            value={scopes}
            onChange={(e) => setScopes(e.target.value)}
            placeholder="openid, email, profile"
          />
          <p className="text-xs text-muted-foreground mt-1">{t("oidc.commaSeparated")}</p>
        </div>
      </div>

      {/* Attribute Mapping */}
      <div className="space-y-3">
        <h3 className="text-sm font-medium">{t("oidc.claimMapping")}</h3>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <Label htmlFor="oidc-email">{t("oidc.emailClaim")}</Label>
            <Input
              id="oidc-email"
              value={emailAttr}
              onChange={(e) => setEmailAttr(e.target.value)}
              placeholder="email"
            />
          </div>
          <div>
            <Label htmlFor="oidc-name">{t("oidc.nameClaim")}</Label>
            <Input
              id="oidc-name"
              value={nameAttr}
              onChange={(e) => setNameAttr(e.target.value)}
              placeholder="name"
            />
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex gap-2 pt-2">
        <Button onClick={handleSave} disabled={!canSave || configureMutation.isPending}>
          {configureMutation.isPending
            ? t("oidc.saving")
            : saved
              ? t("oidc.saved")
              : t("oidc.saveConfiguration")}
        </Button>
        {config && !config.isActive && (
          <Button variant="outline" onClick={handleEnable} disabled={enableMutation.isPending}>
            {enableMutation.isPending ? t("oidc.enabling") : t("oidc.enableSso")}
          </Button>
        )}
      </div>
    </div>
  );
}
